// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-user-patch.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { rows } from './support/auth.ts';
import { createPatchAPIFixture } from './support/patch-api.ts';

describe('SCIM User PATCH paths and pathless operations', () => {
  it('preserves explicitly supplied formatted and display names when patching one name part', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'explicit-name@example.com',
      displayName: 'Ada Lovelace',
      name: { formatted: 'Ada Lovelace', givenName: 'Ada', familyName: 'Lovelace' },
    });

    await patchUserByAPI(created.id, [{ op: 'replace', path: 'name.givenName', value: 'Augusta' }]);

    await expect(getUserByAPI(created.id)).resolves.toMatchObject({
      displayName: 'Ada Lovelace',
      name: { formatted: 'Ada Lovelace', givenName: 'Augusta', familyName: 'Lovelace' },
    });
  });

  it('rejects whitespace inside a simple PATCH attribute path', async () => {
    const { createUserByAPI, patchUserByAPI } = await createPatchAPIFixture();
    const created = await createUserByAPI({ userName: 'path-whitespace@example.com' });

    await expect(
      patchUserByAPI(created.id, [{ op: 'replace', path: 'user Name', value: 'unexpected@example.com' }]),
    ).rejects.toMatchObject({ statusCode: 400, body: expect.objectContaining({ scimType: 'invalidPath' }) });
  });

  it('rejects a PATCH attribute path with a trailing empty segment', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'path-trailing-dot@example.com',
      name: { formatted: 'Original Name' },
    });

    await expect(
      patchUserByAPI(created.id, [{ op: 'replace', path: 'name.', value: { formatted: 'Unexpected Name' } }]),
    ).rejects.toMatchObject({ statusCode: 400, body: expect.objectContaining({ scimType: 'invalidPath' }) });
    expect((await getUserByAPI(created.id)).name).toMatchObject({ formatted: 'Original Name' });
  });

  it('atomically applies pathless object updates and removes externalId', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI, getPersistedUser } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'initial.login@example.com',
      name: { formatted: 'Initial Name' },
      emails: [{ value: 'initial.primary@example.com', primary: true }],
      externalId: 'directory-user-2',
    });
    const original = await getPersistedUser(created.id);

    await patchUserByAPI(created.id, [
      {
        op: 'replace',
        value: {
          userName: 'pathless.login@example.com',
          name: { formatted: 'Pathless Replacement' },
          active: false,
        },
      },
      { op: 'add', value: { emails: [{ value: 'pathless.primary@example.com', primary: true }] } },
      { op: 'remove', path: 'externalId' },
    ]);

    const retrieved = await getUserByAPI(created.id);
    const stored = await getPersistedUser(created.id);
    expect(retrieved).toMatchObject({
      id: created.id,
      userName: 'pathless.login@example.com',
      name: { formatted: 'Pathless Replacement' },
      displayName: 'Pathless Replacement',
      active: false,
      emails: [
        { primary: false, value: 'initial.primary@example.com' },
        { primary: true, value: 'pathless.primary@example.com' },
      ],
    });
    expect(retrieved).not.toHaveProperty('externalId');
    expect(stored.scimUser).toMatchObject({
      id: created.id,
      connectionId: 'workforce',
      userId: original.scimUser.userId,
      userName: 'pathless.login@example.com',
      primaryEmail: 'pathless.primary@example.com',
      displayName: 'Pathless Replacement',
      externalId: null,
      active: false,
    });
    expect(stored.user).toMatchObject({
      id: original.user['id'],
      email: 'pathless.primary@example.com',
      name: 'Pathless Replacement',
    });
  });

  it('rejects pathless remove operations with noTarget', async () => {
    const { createUserByAPI, patchUserByAPI } = await createPatchAPIFixture();
    const created = await createUserByAPI({ userName: 'pathless-remove@example.com' });

    await expect(patchUserByAPI(created.id, [{ op: 'remove' }])).rejects.toMatchObject({
      statusCode: 400,
      body: expect.objectContaining({ scimType: 'noTarget' }),
    });
  });

  it('rejects a read-only path without applying any operation', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI, getPersistedUser } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'unchanged.login@example.com',
      name: { formatted: 'Unchanged Name' },
      emails: [{ value: 'unchanged.primary@example.com', primary: true }],
      externalId: 'directory-user-3',
    });
    const resourceBefore = await getUserByAPI(created.id);
    const canonical = async () => {
      const { scimUser, user } = await getPersistedUser(created.id);
      const [row] = await rows<{ user_name_key: string }>('scim_user');
      return {
        scimUser: {
          userName: scimUser.userName,
          userNameKey: row?.user_name_key,
          primaryEmail: scimUser.primaryEmail,
          displayName: scimUser.displayName,
          externalId: scimUser.externalId,
          active: scimUser.active,
          updatedAt: scimUser.updatedAt,
        },
        user: { email: user['email'], name: user['name'], updatedAt: user['updatedAt'] },
      };
    };
    const before = await canonical();

    const patchError: unknown = await patchUserByAPI(created.id, [
      { op: 'replace', path: 'userName', value: 'must-not-persist.login@example.com' },
      { op: 'replace', path: 'name.formatted', value: 'Must Not Persist' },
      { op: 'replace', path: 'id', value: 'read-only-mutation' },
      { op: 'replace', path: 'emails[type eq "work"].value', value: 'must-not-persist.primary@example.com' },
    ]).catch((error: unknown) => error);

    expect(await getUserByAPI(created.id)).toEqual(resourceBefore);
    expect(await canonical()).toEqual(before);
    expect(patchError).toMatchObject({
      body: expect.objectContaining({
        schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
        status: '400',
        scimType: 'mutability',
      }),
    });
  });

  /**
   * @see https://learn.microsoft.com/en-us/entra/identity/app-provisioning/use-scim-to-provision-users-and-groups
   */
  it('accepts an empty Operations array as a no-op PATCH', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI } = await createPatchAPIFixture();
    const created = await createUserByAPI({ userName: 'no-op-patch@example.com', displayName: 'No Op' });

    await patchUserByAPI(created.id, []);

    await expect(getUserByAPI(created.id)).resolves.toMatchObject({ displayName: 'No Op' });
  });
});
