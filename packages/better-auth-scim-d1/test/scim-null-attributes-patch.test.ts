// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-null-attributes.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createPatchFixture, fullUser, SCIM_ENTERPRISE_USER_SCHEMA } from './support/patch-fixture.ts';

/**
 * @see https://www.rfc-editor.org/rfc/rfc7643#section-2.5
 * @see https://www.rfc-editor.org/rfc/rfc7644#section-3.5.2.3
 */
describe('SCIM PATCH null values', () => {
  it('clears single-valued attributes a replace or add sets to null', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser(fullUser);

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', path: 'title', value: null },
      { op: 'Add', path: 'externalId', value: null },
      { op: 'Replace', path: `${SCIM_ENTERPRISE_USER_SCHEMA}:department`, value: null },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource).not.toHaveProperty('title');
    expect(resource).not.toHaveProperty('externalId');
    expect(resource[SCIM_ENTERPRISE_USER_SCHEMA]).not.toHaveProperty('department');
  });

  it('clears the null sub-attributes of a complex value and applies the rest', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser(fullUser);

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', path: 'name', value: { familyName: 'King', middleName: null, formatted: null } },
      { op: 'Replace', path: `${SCIM_ENTERPRISE_USER_SCHEMA}:manager`, value: { displayName: null } },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource.name).toEqual({ formatted: 'Ada King', givenName: 'Ada', familyName: 'King' });
    expect(resource[SCIM_ENTERPRISE_USER_SCHEMA]).toEqual({
      department: 'R&D',
      manager: { value: 'manager-1' },
    });
  });

  it('clears null attributes in a pathless replace', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser(fullUser);

    const { status, resource } = await patch(`/Users/${user.id}`, [
      {
        op: 'Replace',
        value: {
          title: null,
          'name.middleName': null,
          displayName: 'Ada L',
          [SCIM_ENTERPRISE_USER_SCHEMA]: { department: null, manager: null },
        },
      },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource.displayName).toBe('Ada L');
    expect(resource).not.toHaveProperty('title');
    expect(resource.name).not.toHaveProperty('middleName');
    expect(resource).not.toHaveProperty(SCIM_ENTERPRISE_USER_SCHEMA);
  });

  it('clears null sub-attributes of selected and replaced multi-valued entries', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser({
      ...fullUser,
      addresses: [
        { type: 'work', streetAddress: '1 Main St', country: 'GB' },
        { type: 'home', locality: 'Bath', region: 'Somerset' },
      ],
    });

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', path: 'addresses[type eq "work"].country', value: null },
      { op: 'Replace', path: 'addresses[type eq "home"]', value: { locality: 'Bristol', region: null } },
      { op: 'Replace', path: 'emails', value: [{ value: 'ada@example.com', type: null, primary: null }] },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource.addresses).toEqual([
      { type: 'work', streetAddress: '1 Main St' },
      { type: 'home', locality: 'Bristol' },
    ]);
    expect(resource.emails).toEqual([{ value: 'ada@example.com', primary: true }]);
  });

  it('rejects null for active and required attributes without applying the PATCH', async () => {
    const { createUser, patch, send } = await createPatchFixture();
    const user = await createUser({ ...fullUser, active: false });

    for (const operations of [
      [{ op: 'Replace', path: 'active', value: null }],
      [{ op: 'Replace', value: { title: null, active: null } }],
      [{ op: 'Replace', path: 'userName', value: null }],
      [{ op: 'Replace', path: 'emails', value: null }],
    ]) {
      const { status } = await patch(`/Users/${user.id}`, operations);
      expect({ status: status, sent: operations }).toMatchObject({ status: 400 });
    }

    const { resource } = await send('GET', `/Users/${user.id}`);
    expect(resource.active).toBe(false);
    expect(resource.title).toBe('Engineer');
  });

  it("clears a filtered entry's null sub-attributes when the update also changes its selector", async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser({
      ...fullUser,
      addresses: [{ type: 'work', locality: 'London', country: 'GB' }],
    });

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', path: 'addresses[type eq "work"]', value: { type: 'home', country: null } },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource.addresses).toEqual([{ type: 'home', locality: 'London' }]);
  });

  it('treats clearing a field on an unmatched filtered entry as a no-op', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser({ ...fullUser, addresses: [{ type: 'home', locality: 'Bath' }] });

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', path: 'addresses[type eq "work"]', value: { country: null } },
      { op: 'Replace', path: 'title', value: 'Countess' },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource.addresses).toEqual([{ type: 'home', locality: 'Bath' }]);
    expect(resource.title).toBe('Countess');
  });

  it('clears null sub-attributes of single-element array values', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser({
      ...fullUser,
      addresses: [{ type: 'work', locality: 'London', country: 'GB' }],
    });

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', path: 'addresses[type eq "work"]', value: [{ locality: 'Bristol', country: null }] },
      {
        op: 'Replace',
        path: `${SCIM_ENTERPRISE_USER_SCHEMA}:manager`,
        value: [{ value: 'manager-2', displayName: null }],
      },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource.addresses).toEqual([{ type: 'work', locality: 'Bristol' }]);
    expect(resource[SCIM_ENTERPRISE_USER_SCHEMA]?.['manager']).toEqual({ value: 'manager-2' });
  });

  it('clears Enterprise attributes through the enterprise path alias', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser(fullUser);

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', path: 'enterprise', value: { department: null } },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource[SCIM_ENTERPRISE_USER_SCHEMA]).toEqual({ manager: { value: 'manager-1' } });
  });
});
