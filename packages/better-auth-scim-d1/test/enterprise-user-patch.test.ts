// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-enterprise-user.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { BASE_URL } from './support/auth.ts';
import {
  createEnterpriseFixture,
  createWorkforceUser,
  type EnterpriseFixture,
  storedAttributes,
  storedAttributesText,
} from './support/enterprise.ts';
import {
  SCIM_ENTERPRISE_USER_SCHEMA as ENTERPRISE,
  SCIM_PATCH_SCHEMA,
  SCIM_USER_SCHEMA,
} from './support/scim-http.ts';

function patchUser(
  fixture: EnterpriseFixture,
  id: string,
  attributes: string | undefined,
  operations: unknown[],
) {
  const query = attributes === undefined ? '' : `?attributes=${encodeURIComponent(attributes)}`;
  return fixture.send(`/scim/v2/Users/${encodeURIComponent(id)}${query}`, {
    method: 'PATCH',
    token: 'workforce-token',
    body: { schemas: [SCIM_PATCH_SCHEMA], Operations: operations },
  });
}

describe('SCIM Enterprise User PATCH', () => {
  it('patches core and Enterprise User attributes through Entra and RFC path shapes', async () => {
    const fixture = await createEnterpriseFixture();
    const manager = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'manager@example.com',
      displayName: 'Priya Shah',
    });
    const managerRef = `${BASE_URL}/api/auth/scim/v2/Users/${manager.id}`;
    const report = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'report@example.com',
      displayName: 'Jordan Lee',
      name: { formatted: 'Jordan Quinn Lee', givenName: 'Jordan', middleName: 'Quinn', familyName: 'Lee' },
      title: 'Analyst',
      phoneNumbers: [{ value: '+1-555-0100', type: 'work', primary: true }],
    });

    const patchResponse = await patchUser(
      fixture,
      report.id,
      [
        'title',
        'name',
        'phoneNumbers',
        'addresses',
        `${ENTERPRISE}:department`,
        `${ENTERPRISE}:costCenter`,
        `${ENTERPRISE}:division`,
        `${ENTERPRISE}:manager`,
      ].join(','),
      [
        { op: 'Replace', path: `${ENTERPRISE}:manager`, value: manager.id },
        { op: 'Replace', value: { title: 'Senior Analyst', [`${ENTERPRISE}:department`]: 'Finance' } },
        {
          op: 'Add',
          path: 'addresses',
          value: [
            {
              streetAddress: '1 Finance Way',
              locality: 'Seattle',
              region: 'WA',
              postalCode: '98101',
              country: 'US',
              type: 'work',
              primary: true,
            },
          ],
        },
        { op: 'Replace', path: 'phoneNumbers[type eq "work"].value', value: '+1-555-0199' },
        { op: 'Add', path: 'phoneNumbers', value: [{ value: '+1-555-0177', type: 'mobile', primary: true }] },
        { op: 'Replace', path: 'name', value: { givenName: 'Jordana' } },
        { op: 'Replace', path: `${ENTERPRISE}:costCenter`, value: 'CC-204' },
        { op: 'Replace', path: ENTERPRISE, value: { division: 'Financial Planning' } },
        {
          op: 'Add',
          path: 'manager',
          value: [{ value: manager.id, $ref: managerRef, displayName: 'Client supplied manager name' }],
        },
      ],
    );
    const patchedReport: unknown = await patchResponse.json();
    expect({ status: patchResponse.status, body: patchedReport }).toMatchObject({ status: 200 });
    const phoneNumbers = [
      { value: '+1-555-0199', type: 'work', primary: false },
      { value: '+1-555-0177', type: 'mobile', primary: true },
    ];
    const name = {
      formatted: 'Jordan Quinn Lee',
      givenName: 'Jordana',
      middleName: 'Quinn',
      familyName: 'Lee',
    };
    const address = {
      streetAddress: '1 Finance Way',
      locality: 'Seattle',
      region: 'WA',
      postalCode: '98101',
      country: 'US',
      type: 'work',
      primary: true,
    };
    const enterprise = {
      department: 'Finance',
      costCenter: 'CC-204',
      division: 'Financial Planning',
      manager: { value: manager.id, $ref: managerRef },
    };
    expect(patchedReport).toEqual({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      id: report.id,
      title: 'Senior Analyst',
      name,
      phoneNumbers,
      addresses: [address],
      [ENTERPRISE]: enterprise,
    });
    expect(await storedAttributes(report.id)).toMatchObject({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      title: 'Senior Analyst',
      phoneNumbers,
      addresses: [{ streetAddress: '1 Finance Way', locality: 'Seattle', type: 'work' }],
      enterprise,
      name,
    });
    expect(await storedAttributesText(report.id)).not.toContain('displayName');

    const managerValueResponse = await patchUser(fixture, report.id, `${ENTERPRISE}:manager`, [
      { op: 'Replace', path: 'manager.value', value: manager.id },
      { op: 'Replace', path: 'manager.$ref', value: managerRef },
    ]);
    expect(managerValueResponse.status).toBe(200);
    expect(await managerValueResponse.json()).toEqual({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      id: report.id,
      [ENTERPRISE]: { manager: { value: manager.id, $ref: managerRef } },
    });

    const readOnlyManagerResponse = await patchUser(fixture, report.id, undefined, [
      { op: 'Replace', path: 'manager.displayName', value: 'Must not persist' },
    ]);
    expect(readOnlyManagerResponse.status).toBe(400);
    expect(await readOnlyManagerResponse.json()).toMatchObject({ scimType: 'mutability' });
    expect(await storedAttributesText(report.id)).not.toContain('Must not persist');

    const removeResponse = await patchUser(
      fixture,
      report.id,
      ['title', 'phoneNumbers', 'addresses', ENTERPRISE].join(','),
      [
        { op: 'Remove', path: 'title' },
        { op: 'Remove', path: 'addresses[type eq "work"]' },
        { op: 'Remove', path: `${ENTERPRISE}:department` },
        { op: 'Remove', path: 'manager' },
      ],
    );
    expect(removeResponse.status).toBe(200);
    expect(await removeResponse.json()).toEqual({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      id: report.id,
      phoneNumbers,
      [ENTERPRISE]: { costCenter: 'CC-204', division: 'Financial Planning' },
    });

    const missingManagerValueResponse = await patchUser(fixture, report.id, `${ENTERPRISE}:manager`, [
      { op: 'Replace', path: 'manager.value', value: manager.id },
    ]);
    expect(missingManagerValueResponse.status).toBe(200);
    expect(await missingManagerValueResponse.json()).toEqual({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      id: report.id,
      [ENTERPRISE]: { manager: { value: manager.id } },
    });

    const missingUnfilteredSubattributeResponse = await patchUser(fixture, report.id, 'phoneNumbers', [
      { op: 'Remove', path: 'phoneNumbers' },
      { op: 'Replace', path: 'phoneNumbers.value', value: '+1-555-0188' },
    ]);
    expect(missingUnfilteredSubattributeResponse.status).toBe(200);
    expect(await missingUnfilteredSubattributeResponse.json()).toEqual({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      id: report.id,
      phoneNumbers: [{ value: '+1-555-0188' }],
    });

    const beforeRejectedPatch = await storedAttributesText(report.id);
    const rejectedResponse = await patchUser(fixture, report.id, undefined, [
      { op: 'Replace', path: 'title', value: 'Must not persist' },
      {
        op: 'Replace',
        path: 'urn:ietf:params:scim:schemas:extension:Microsoft:Entra:2.0:User:department',
        value: 'Unsupported',
      },
    ]);
    expect(rejectedResponse.status).toBe(400);
    expect(await rejectedResponse.json()).toMatchObject({ scimType: 'invalidPath' });
    expect(await storedAttributesText(report.id)).toBe(beforeRejectedPatch);
  });
});
