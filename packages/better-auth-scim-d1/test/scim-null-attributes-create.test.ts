// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-null-attributes.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  createPatchFixture,
  fullUser,
  SCIM_ENTERPRISE_USER_SCHEMA,
  SCIM_USER_SCHEMA,
} from './support/patch-fixture.ts';

/**
 * @see https://github.com/better-auth/better-auth/issues/11015
 * @see https://www.rfc-editor.org/rfc/rfc7643#section-2.5
 */
describe('SCIM null attributes on create and replace', () => {
  /**
   * @see https://learn.microsoft.com/en-us/entra/identity/app-provisioning/use-scim-to-provision-users-and-groups
   */
  it("provisions Microsoft Entra's documented create request with top-level null attributes", async () => {
    const { createUser } = await createPatchFixture();
    const user = await createUser({
      externalId: 'jyoung',
      userName: 'jyoung@testuser.com',
      active: true,
      addresses: null,
      displayName: 'Joy Young',
      emails: [{ type: 'work', value: 'jyoung@contoso.com', primary: true }],
      meta: { resourceType: 'User' },
      name: { familyName: 'Young', givenName: 'Joy' },
      phoneNumbers: null,
      preferredLanguage: null,
      title: null,
    });

    expect(user.userName).toBe('jyoung@testuser.com');
    expect(user.displayName).toBe('Joy Young');
    expect(user).not.toHaveProperty('title');
    expect(user).not.toHaveProperty('addresses');
  });

  it('treats null sub-attributes as unassigned', async () => {
    const { createUser } = await createPatchFixture();
    const user = await createUser(
      {
        userName: 'member@example.com',
        name: { givenName: 'Ada', familyName: 'Lovelace', middleName: null },
        emails: [{ value: 'member@example.com', type: null, primary: null }],
        addresses: [{ type: 'work', streetAddress: '44 Montgomery St', formatted: null, country: null }],
        [SCIM_ENTERPRISE_USER_SCHEMA]: {
          department: null,
          manager: { value: 'manager-1', $ref: null, displayName: null },
        },
      },
      [SCIM_USER_SCHEMA, SCIM_ENTERPRISE_USER_SCHEMA],
    );

    expect(user.name).not.toHaveProperty('middleName');
    expect(user.emails).toEqual([{ value: 'member@example.com', primary: true }]);
    expect(user.addresses).toEqual([{ type: 'work', streetAddress: '44 Montgomery St' }]);
    expect(user[SCIM_ENTERPRISE_USER_SCHEMA]).toEqual({ manager: { value: 'manager-1' } });
  });

  it('clears attributes a PUT sends as null', async () => {
    const { createUser, send } = await createPatchFixture();
    const user = await createUser(fullUser, fullUser.schemas);

    const { status, resource } = await send('PUT', `/Users/${user.id}`, {
      ...fullUser,
      title: null,
      name: { ...fullUser.name, middleName: null },
      [SCIM_ENTERPRISE_USER_SCHEMA]: { department: null, manager: { value: null, $ref: null } },
    });

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource).not.toHaveProperty('title');
    expect(resource.name).not.toHaveProperty('middleName');
    expect(resource).not.toHaveProperty(SCIM_ENTERPRISE_USER_SCHEMA);
  });

  it('still rejects a null active value', async () => {
    const { createUser, send } = await createPatchFixture();
    const post = await send('POST', '/Users', {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'inactive@example.com',
      active: null,
    });
    expect(post.status).toBe(400);

    const user = await createUser({ userName: 'inactive@example.com', active: false });
    const put = await send('PUT', `/Users/${user.id}`, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'inactive@example.com',
      active: null,
    });
    expect(put.status).toBe(400);
    expect((await send('GET', `/Users/${user.id}`)).resource.active).toBe(false);
  });

  it('rejects null required attributes and null array entries', async () => {
    const { send } = await createPatchFixture();
    for (const body of [
      { schemas: [SCIM_USER_SCHEMA], userName: null },
      { schemas: [SCIM_USER_SCHEMA], userName: 'entries@example.com', emails: [null] },
    ]) {
      const { status } = await send('POST', '/Users', body);
      expect({ status: status, sent: body }).toMatchObject({ status: 400 });
    }
  });
});
