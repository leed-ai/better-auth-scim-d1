// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-active-normalization.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { ENTRA_VALIDATOR_STRING_PRIMARY_USER } from './fixtures/entra-validator-user.ts';
import { createActiveInstance, createActiveUser } from './support/active-normalization.ts';
import { persisted } from './support/persisted.ts';
import { at, SCIM_ENTERPRISE_USER_SCHEMA, SCIM_PATCH_SCHEMA, SCIM_USER_SCHEMA } from './support/scim-http.ts';

async function patchPrimaryRole(path: string) {
  const instance = await createActiveInstance();
  const created = await createActiveUser(instance, true, 'patch-primary@example.com');
  const userURL = `${instance.usersURL}/${encodeURIComponent(created.id)}`;
  const addRole = await instance.send(userURL, 'PATCH', {
    schemas: [SCIM_PATCH_SCHEMA],
    Operations: [
      { op: 'add', path: 'roles', value: [{ value: 'engineer', type: 'primary-role', primary: false }] },
    ],
  });
  expect(addRole.status).toBe(200);
  const response = await instance.send(userURL, 'PATCH', {
    schemas: [SCIM_PATCH_SCHEMA],
    Operations: [{ op: 'replace', path, value: 'true' }],
  });
  expect(response.status).toBe(200);
  const resource = await (
    await instance.send(userURL)
  ).json<{ roles: { type?: string; primary?: unknown }[] }>();
  return resource.roles.find((role) => role.type === 'primary-role');
}

describe('SCIM User multi-valued primary HTTP normalization', () => {
  it.each([
    { attribute: 'emails', entry: { value: 'primary-http@example.com', type: 'work', primary: 'true' } },
    { attribute: 'addresses', entry: { formatted: '1 Infinite Loop', type: 'work', primary: 'true' } },
    { attribute: 'roles', entry: { value: 'engineer', primary: 'true' } },
    { attribute: 'phoneNumbers', entry: { value: '+1-555-0100', type: 'work', primary: 'true' } },
    { attribute: 'entitlements', entry: { value: 'license', primary: 'true' } },
  ])(
    'normalizes a string primary for $attribute at the real HTTP create ingress',
    async ({ attribute, entry }) => {
      const instance = await createActiveInstance();
      const response = await instance.send(instance.usersURL, 'POST', {
        schemas: [SCIM_USER_SCHEMA],
        userName: `${attribute}-primary@example.com`,
        displayName: 'Entra Primary User',
        emails: [{ value: `${attribute}-primary@example.com`, type: 'work', primary: true }],
        [attribute]: [entry],
      });

      expect(response.status).toBe(201);
      const primary = at(await response.json(), attribute, 0, 'primary');
      expect(primary).toBe(true);
      expect(typeof primary).toBe('boolean');
    },
  );

  it("creates a user from the Microsoft SCIM Validator's exact string-primary payload", async () => {
    const instance = await createActiveInstance();
    const response = await instance.send(instance.usersURL, 'POST', ENTRA_VALIDATOR_STRING_PRIMARY_USER);

    expect(response.status).toBe(201);
    const resource: unknown = await response.json();
    for (const path of [
      ['active'],
      ['emails', 0, 'primary'],
      ['addresses', 0, 'primary'],
      ['roles', 0, 'primary'],
    ]) {
      expect(at(resource, ...path)).toBe(true);
    }
    expect(at(resource, SCIM_ENTERPRISE_USER_SCHEMA, 'manager')).toEqual({ value: 'validator-manager-id' });

    const stored = (await persisted.scimUsers()).find((user) => user.id === at(resource, 'id'));
    expect(stored?.active).toBe(true);
    expect(typeof stored?.active).toBe('boolean');
  });

  it('normalizes a string primary through a filtered PATCH path at the real HTTP ingress', async () => {
    const primaryRole = await patchPrimaryRole('roles[type eq "primary-role"].primary');
    expect(primaryRole?.primary).toBe(true);
    expect(typeof primaryRole?.primary).toBe('boolean');
  });

  it('normalizes a string primary through a whitespace-padded filtered PATCH path', async () => {
    const primaryRole = await patchPrimaryRole('roles [ type eq "primary-role" ] . primary');
    expect(primaryRole?.primary).toBe(true);
    expect(typeof primaryRole?.primary).toBe('boolean');
  });
});
