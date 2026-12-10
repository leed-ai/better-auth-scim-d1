// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-enterprise-user.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  createEnterpriseFixture,
  createWorkforceUser,
  type EnterpriseFixture,
  type SCIMUserResponse,
} from './support/enterprise.ts';
import {
  SCIM_ENTERPRISE_USER_SCHEMA as ENTERPRISE,
  SCIM_PATCH_SCHEMA,
  SCIM_USER_SCHEMA,
} from './support/scim-http.ts';

async function patchUser(fixture: EnterpriseFixture, path: string, operations: unknown[]) {
  const response = await fixture.send(path, {
    method: 'PATCH',
    token: 'workforce-token',
    body: { schemas: [SCIM_PATCH_SCHEMA], Operations: operations },
  });
  const body = await response.json<SCIMUserResponse>();
  expect({ status: response.status, body: body }).toMatchObject({ status: 200 });
  return body;
}

describe('SCIM Enterprise User Microsoft Entra PATCH shapes', () => {
  it("applies Microsoft Entra's full multi-op Replace Attributes PATCH shape", async () => {
    const fixture = await createEnterpriseFixture();
    const user = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      userName: 'replace-attributes@example.com',
      displayName: 'Replace Attributes',
      name: { givenName: 'Replace', familyName: 'Attributes' },
      emails: [{ value: 'replace-attributes@example.com', type: 'work', primary: true }],
      phoneNumbers: [{ value: '+1-555-0100', type: 'work', primary: true }],
      addresses: [
        {
          formatted: '1 Old Way',
          streetAddress: '1 Old Way',
          locality: 'Redmond',
          region: 'WA',
          postalCode: '98052',
          country: 'US',
          type: 'work',
          primary: true,
        },
      ],
      roles: [{ value: 'engineer', display: 'Engineer', primary: true }],
      [ENTERPRISE]: { employeeNumber: '1' },
    });
    const attributes = [
      'displayName',
      'title',
      'userType',
      'preferredLanguage',
      'locale',
      'timezone',
      'emails',
      'phoneNumbers',
      'addresses',
      'roles',
      `${ENTERPRISE}:employeeNumber`,
    ].join(',');

    const patched = await patchUser(
      fixture,
      `/scim/v2/Users/${encodeURIComponent(user.id)}?attributes=${encodeURIComponent(attributes)}`,
      [
        { op: 'Replace', path: 'emails[primary eq true].value', value: 'replaced@example.com' },
        { op: 'Replace', path: 'phoneNumbers[primary eq true].value', value: '+1-555-0199' },
        { op: 'Replace', path: 'addresses[primary eq true].formatted', value: '2 New Way' },
        { op: 'Replace', path: 'addresses[primary eq true].streetAddress', value: '2 New Way' },
        { op: 'Replace', path: 'addresses[primary eq true].locality', value: 'Bellevue' },
        { op: 'Replace', path: 'addresses[primary eq true].region', value: 'WA' },
        { op: 'Replace', path: 'addresses[primary eq true].postalCode', value: '98004' },
        { op: 'Replace', path: 'addresses[primary eq true].country', value: 'US' },
        { op: 'Replace', path: 'roles[primary eq true].value', value: 'senior-engineer' },
        { op: 'Replace', path: 'roles[primary eq true].display', value: 'Senior Engineer' },
        { op: 'Replace', path: 'displayName', value: ['Replaced Attributes'] },
        { op: 'Replace', path: 'title', value: ['Senior Engineer'] },
        { op: 'Replace', path: 'userType', value: ['Employee'] },
        { op: 'Replace', path: 'preferredLanguage', value: ['en-US'] },
        { op: 'Replace', path: 'locale', value: ['en-US'] },
        { op: 'Replace', path: 'timezone', value: ['America/Los_Angeles'] },
        { op: 'Replace', path: `${ENTERPRISE}:employeeNumber`, value: ['99999'] },
      ],
    );
    expect(patched).toMatchObject({
      displayName: 'Replaced Attributes',
      title: 'Senior Engineer',
      userType: 'Employee',
      preferredLanguage: 'en-US',
      locale: 'en-US',
      timezone: 'America/Los_Angeles',
      emails: [{ value: 'replaced@example.com', primary: true }],
      phoneNumbers: [{ value: '+1-555-0199', primary: true }],
      addresses: [
        {
          formatted: '2 New Way',
          streetAddress: '2 New Way',
          locality: 'Bellevue',
          region: 'WA',
          postalCode: '98004',
          country: 'US',
          primary: true,
        },
      ],
      roles: [{ value: 'senior-engineer', display: 'Senior Engineer', primary: true }],
      [ENTERPRISE]: { employeeNumber: '99999' },
    });
  });

  it("applies Entra's captured flat-key pathless replace alongside primary filters", async () => {
    const fixture = await createEnterpriseFixture();
    const user = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      userName: 'flat-key-replace@example.com',
      name: { formatted: 'Original' },
      emails: [{ value: 'flat-key-replace@example.com', primary: true }],
      phoneNumbers: [{ value: '+1-555-0100', primary: true }],
      addresses: [{ formatted: '1 Old Way', primary: true }],
      roles: [{ value: 'engineer', display: 'Engineer', primary: true }],
      entitlements: [{ value: 'vpn', display: 'VPN', primary: true }],
      [ENTERPRISE]: { manager: 'manager-id' },
    });

    const patched = await patchUser(fixture, `/scim/v2/Users/${encodeURIComponent(user.id)}`, [
      { op: 'replace', path: 'emails[primary eq true].value', value: 'flat-key-replaced@example.com' },
      { op: 'replace', path: 'phoneNumbers[primary eq true].value', value: '+1-555-0199' },
      { op: 'replace', path: 'roles[primary eq true].value', value: 'senior-engineer' },
      { op: 'replace', path: 'entitlements[primary eq true].value', value: 'vpn-admin' },
      {
        op: 'replace',
        value: {
          displayName: 'Flat Key Replace',
          'name.formatted': 'Replaced',
          'name.givenName': 'First',
          [`${ENTERPRISE}:employeeNumber`]: '99999',
        },
      },
    ]);
    const expected = {
      displayName: 'Flat Key Replace',
      name: { formatted: 'Replaced', givenName: 'First' },
      emails: [{ value: 'flat-key-replaced@example.com', primary: true }],
      phoneNumbers: [{ value: '+1-555-0199', primary: true }],
      roles: [{ value: 'senior-engineer', primary: true }],
      entitlements: [{ value: 'vpn-admin', primary: true }],
      [ENTERPRISE]: { employeeNumber: '99999', manager: { value: 'manager-id' } },
    };
    expect(patched).toMatchObject(expected);

    const listResponse = await fixture.send(
      `/scim/v2/Users?filter=${encodeURIComponent('userName eq "flat-key-replace@example.com"')}`,
      { token: 'workforce-token' },
    );
    const list = await listResponse.json<{ Resources: SCIMUserResponse[] }>();
    expect(list.Resources).toHaveLength(1);
    expect(list.Resources[0]).toMatchObject(expected);
  });

  it('resolves the quoted string-literal primary filter variant', async () => {
    const fixture = await createEnterpriseFixture();
    const user = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'quoted-primary-filter@example.com',
      roles: [{ value: 'engineer', primary: true }],
    });
    const patched = await patchUser(
      fixture,
      `/scim/v2/Users/${encodeURIComponent(user.id)}?attributes=roles`,
      [{ op: 'Replace', path: 'roles[primary eq "true"].value', value: 'senior-engineer' }],
    );
    expect(patched.roles).toEqual([{ value: 'senior-engineer', primary: true }]);
  });

  it('creates a primary-filtered replace target when no value is currently primary', async () => {
    const fixture = await createEnterpriseFixture();
    const user = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'no-primary-match@example.com',
      roles: [{ value: 'engineer', primary: false }],
    });
    const patched = await patchUser(fixture, `/scim/v2/Users/${encodeURIComponent(user.id)}`, [
      { op: 'Replace', path: 'roles[primary eq true].value', value: 'senior-engineer' },
    ]);
    expect(patched.roles).toEqual([
      { value: 'engineer', primary: false },
      { value: 'senior-engineer', primary: true },
    ]);
  });
});
