// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-attribute-names.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { canonicalizeSCIMResourceAttributeNames } from '../src/attribute-names.ts';
import { stripSCIMResourceNullAttributes } from '../src/null-attributes.ts';
import {
  createPatchFixture,
  SCIM_ENTERPRISE_USER_SCHEMA,
  SCIM_USER_SCHEMA,
} from './support/patch-fixture.ts';

const USER_SCHEMAS = [SCIM_USER_SCHEMA, SCIM_ENTERPRISE_USER_SCHEMA];

/**
 * @see https://www.rfc-editor.org/rfc/rfc7643#section-2.1
 */
describe('SCIM attribute names are case-insensitive', () => {
  it('applies User attributes sent with different letter case', async () => {
    const { createUser } = await createPatchFixture();
    const user = await createUser(
      {
        UserName: 'ada@example.com',
        Name: { GivenName: 'Ada', FamilyName: 'Lovelace' },
        Emails: [{ Value: 'ada@example.com', Type: 'work', Primary: true }],
        Addresses: [{ Type: 'work', Locality: 'London' }],
        Title: 'Engineer',
        'URN:IETF:PARAMS:SCIM:SCHEMAS:EXTENSION:ENTERPRISE:2.0:USER': {
          Department: 'R&D',
          Manager: { Value: 'manager-1' },
        },
      },
      USER_SCHEMAS,
    );

    expect(user.userName).toBe('ada@example.com');
    expect(user.name).toEqual({ formatted: 'Ada Lovelace', givenName: 'Ada', familyName: 'Lovelace' });
    expect(user.emails).toEqual([{ value: 'ada@example.com', type: 'work', primary: true }]);
    expect(user.addresses).toEqual([{ type: 'work', locality: 'London' }]);
    expect(user.title).toBe('Engineer');
    expect(user[SCIM_ENTERPRISE_USER_SCHEMA]).toEqual({ department: 'R&D', manager: { value: 'manager-1' } });
  });

  it('deactivates a User through a PUT that sends Active', async () => {
    const { createUser, send } = await createPatchFixture();
    const user = await createUser({ userName: 'active@example.com' }, USER_SCHEMAS);

    const { status, resource } = await send('PUT', `/Users/${user.id}`, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'active@example.com',
      Active: false,
    });

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource.active).toBe(false);
  });

  it('rejects Active: null and keys that differ only by letter case', async () => {
    const { createUser, patch, send } = await createPatchFixture();
    const user = await createUser({ userName: 'inactive@example.com', active: false }, USER_SCHEMAS);

    const nullActive = await send('PUT', `/Users/${user.id}`, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'inactive@example.com',
      Active: null,
    });
    expect(nullActive.status).toBe(400);

    const duplicate = await send('PUT', `/Users/${user.id}`, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'inactive@example.com',
      active: false,
      Active: true,
    });
    expect(duplicate.status).toBe(400);
    expect(duplicate.resource.scimType).toBe('invalidSyntax');

    const duplicatePatch = await patch(`/Users/${user.id}`, [
      { op: 'Replace', value: { title: 'Countess', Title: 'Engineer' } },
    ]);
    expect(duplicatePatch.status).toBe(400);
    expect(duplicatePatch.resource.scimType).toBe('invalidSyntax');

    expect((await send('GET', `/Users/${user.id}`)).resource.active).toBe(false);
  });

  it('applies PATCH values whose keys use different letter case', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser(
      {
        userName: 'patch@example.com',
        name: { givenName: 'Ada', familyName: 'Lovelace' },
        addresses: [{ type: 'work', locality: 'London', country: 'GB' }],
      },
      USER_SCHEMAS,
    );

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', value: { Title: 'Countess', Active: false } },
      { op: 'Replace', path: 'addresses[type eq "work"]', value: { Country: 'FR' } },
      { op: 'Replace', path: 'emails', value: [{ Value: 'patch@example.com', Primary: true }] },
      {
        op: 'Replace',
        path: SCIM_ENTERPRISE_USER_SCHEMA,
        value: { Department: 'R&D', Manager: { Value: 'manager-1' } },
      },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource.title).toBe('Countess');
    expect(resource.active).toBe(false);
    expect(resource.addresses).toEqual([{ type: 'work', locality: 'London', country: 'FR' }]);
    expect(resource.emails).toEqual([{ value: 'patch@example.com', primary: true }]);
    expect(resource[SCIM_ENTERPRISE_USER_SCHEMA]).toEqual({
      department: 'R&D',
      manager: { value: 'manager-1' },
    });
  });

  it('normalizes Microsoft Entra string Booleans sent under a differently cased key', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser({ userName: 'entra@example.com' }, USER_SCHEMAS);

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', path: 'emails', value: [{ value: 'entra@example.com', Primary: 'True' }] },
      { op: 'Replace', value: { Active: 'False' } },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource.emails).toEqual([{ value: 'entra@example.com', primary: true }]);
    expect(resource.active).toBe(false);
  });

  it('applies differently cased keys under pathless alias and qualified paths', async () => {
    const { createUser, patch } = await createPatchFixture();
    const user = await createUser({ userName: 'alias@example.com' }, USER_SCHEMAS);

    const { status, resource } = await patch(`/Users/${user.id}`, [
      { op: 'Replace', value: { enterprise: { Department: 'Finance' } } },
      { op: 'Replace', value: { manager: { Value: 'manager-1' } } },
      {
        op: 'Replace',
        value: { [`${SCIM_ENTERPRISE_USER_SCHEMA}:costCenter`]: 'CC-1', 'name.GivenName': 'Ada' },
      },
    ]);

    expect({ status: status, sent: resource }).toMatchObject({ status: 200 });
    expect(resource[SCIM_ENTERPRISE_USER_SCHEMA]).toEqual({
      department: 'Finance',
      costCenter: 'CC-1',
      manager: { value: 'manager-1' },
    });
    expect(resource.name?.['givenName']).toBe('Ada');
  });

  it('keeps a __proto__ key as data instead of changing the prototype', () => {
    const resource: unknown = JSON.parse(
      '{"UserName":"a@example.com","__proto__":{"active":false},"title":null}',
    );
    for (const normalized of [
      canonicalizeSCIMResourceAttributeNames('User', resource),
      stripSCIMResourceNullAttributes(resource),
    ]) {
      expect(Object.getPrototypeOf(normalized)).toBe(Object.prototype);
      expect(
        typeof normalized === 'object' && normalized !== null && Object.hasOwn(normalized, '__proto__'),
      ).toBe(true);
    }
  });
});
