// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-entra-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { ENTRA_MAPPING_OPERATIONS } from './fixtures/entra-attribute-mappings.ts';
import { createEntraInstance } from './support/entra.ts';
import { at } from './support/scim-http.ts';

describe('SCIM User PATCH against Microsoft Entra ID attribute mappings', () => {
  it('creates a filtered phone number and keeps the operations bundled with it', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({
      userName: 'bundled-phone@example.com',
      name: { givenName: 'Ada', familyName: 'Lovelace' },
    });
    const patched = await entra.patchUser(user['id'], ENTRA_MAPPING_OPERATIONS.bundledWorkPhone);
    expect(patched.status).toBe(200);
    expect(patched.body['phoneNumbers']).toEqual([{ value: '+1-555-0100', type: 'work' }]);
    expect(at(patched.body, 'name', 'familyName')).toBe('King');
  });

  it('creates a filtered address sub-attribute', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({ userName: 'missing-address@example.com' });
    const patched = await entra.patchUser(user['id'], ENTRA_MAPPING_OPERATIONS.workPostalCode);
    expect(patched.status).toBe(200);
    expect(patched.body['addresses']).toEqual([{ type: 'work', postalCode: '94105' }]);
  });

  it('creates filtered roles and entitlements', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({ userName: 'missing-role@example.com' });
    const patched = await entra.patchUser(user['id'], ENTRA_MAPPING_OPERATIONS.workRoleAndEntitlement);
    expect(patched.status).toBe(200);
    expect(patched.body['roles']).toEqual([{ value: 'engineer', type: 'work' }]);
    expect(patched.body['entitlements']).toEqual([{ value: 'vpn', type: 'work' }]);
  });

  it('creates a filtered email without moving the primary address', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({
      userName: 'primary-email@example.com',
      emails: [{ value: 'primary-email@example.com', type: 'work', primary: true }],
    });
    const patched = await entra.patchUser(user['id'], ENTRA_MAPPING_OPERATIONS.otherEmail);
    expect(patched.status).toBe(200);
    expect(patched.body['emails']).toEqual([
      { value: 'primary-email@example.com', type: 'work', primary: true },
      { value: 'other-email@example.com', type: 'other', primary: false },
    ]);
  });

  it('creates a single primary value for a quoted primary filter', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({
      userName: 'quoted-primary@example.com',
      roles: [{ value: 'engineer', primary: false }],
    });
    const patched = await entra.patchUser(user['id'], ENTRA_MAPPING_OPERATIONS.quotedPrimaryRole);
    expect(patched.status).toBe(200);
    expect(patched.body['roles']).toEqual([
      { value: 'engineer', primary: false },
      { value: 'senior-engineer', primary: true },
    ]);
  });

  it('updates a populated filtered phone number in place', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({
      userName: 'populated-phone@example.com',
      phoneNumbers: [{ value: '+1-555-0100', type: 'work' }],
    });
    const patched = await entra.patchUser(user['id'], ENTRA_MAPPING_OPERATIONS.updatedWorkPhone);
    expect(patched.status).toBe(200);
    expect(patched.body['phoneNumbers']).toEqual([{ value: '+1-555-0199', type: 'work' }]);
  });

  it('rejects a remove operation without a path', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({ userName: 'pathless-remove@example.com' });
    const patched = await entra.patchUser(user['id'], ENTRA_MAPPING_OPERATIONS.pathlessRemove);
    expect(patched).toMatchObject({ status: 400, body: { scimType: 'noTarget' } });
  });
});
