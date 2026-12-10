// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-enterprise-user.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { BJENSEN_MANAGER_REF, ENTERPRISE_BJENSEN } from './fixtures/enterprise-bjensen.ts';
import { rows } from './support/auth.ts';
import {
  createEnterpriseFixture,
  createWorkforceUser,
  type EnterpriseFixture,
  type SCIMUserResponse,
  storedAttributes,
} from './support/enterprise.ts';
import { persisted } from './support/persisted.ts';
import {
  SCIM_ENTERPRISE_USER_SCHEMA as ENTERPRISE,
  SCIM_PATCH_SCHEMA,
  SCIM_USER_SCHEMA,
} from './support/scim-http.ts';

async function getWorkforce(fixture: EnterpriseFixture, id: string, query = '') {
  return await fixture.send(`/scim/v2/Users/${encodeURIComponent(id)}${query}`, { token: 'workforce-token' });
}

describe('SCIM classic Enterprise User provisioning', () => {
  it('persists and projects a Microsoft-style Enterprise User through HTTP', async () => {
    const fixture = await createEnterpriseFixture();
    const created = await createWorkforceUser(fixture, ENTERPRISE_BJENSEN);
    expect(created).toMatchObject({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      externalId: '701984',
      userName: 'bjensen@example.com',
      name: ENTERPRISE_BJENSEN.name,
      title: 'Tour Guide',
      userType: 'Employee',
      preferredLanguage: 'en-US',
      locale: 'en-US',
      timezone: 'America/Los_Angeles',
      phoneNumbers: ENTERPRISE_BJENSEN.phoneNumbers,
      addresses: ENTERPRISE_BJENSEN.addresses,
      roles: ENTERPRISE_BJENSEN.roles,
      entitlements: ENTERPRISE_BJENSEN.entitlements,
      [ENTERPRISE]: {
        employeeNumber: '701984',
        costCenter: '4130',
        organization: 'Universal Studios',
        division: 'Theme Park',
        department: 'Tour Operations',
        manager: { value: '26118915', $ref: BJENSEN_MANAGER_REF },
      },
    });
    expect(created[ENTERPRISE]?.manager).not.toHaveProperty('displayName');
    expect(fixture.resolvedUsers).toHaveLength(1);
    expect(fixture.resolvedUsers[0]).toMatchObject({
      title: 'Tour Guide',
      phoneNumbers: ENTERPRISE_BJENSEN.phoneNumbers,
      enterprise: { employeeNumber: '701984', manager: { value: '26118915' } },
    });

    const getResponse = await getWorkforce(fixture, created.id);
    expect(getResponse.status).toBe(200);
    expect(await getResponse.json()).toMatchObject(created);

    const entireExtensionResponse = await getWorkforce(
      fixture,
      created.id,
      `?attributes=${encodeURIComponent(ENTERPRISE)}`,
    );
    expect(entireExtensionResponse.status).toBe(200);
    const entireExtension = await entireExtensionResponse.json<Record<string, unknown>>();
    expect(Object.keys(entireExtension).toSorted()).toEqual([ENTERPRISE, 'id', 'schemas'].toSorted());
    expect(entireExtension[ENTERPRISE]).toMatchObject({
      department: 'Tour Operations',
      manager: { value: '26118915', $ref: BJENSEN_MANAGER_REF },
    });

    const departmentResponse = await getWorkforce(
      fixture,
      created.id,
      `?attributes=${encodeURIComponent(`${ENTERPRISE.toUpperCase()}:department`)}`,
    );
    expect(departmentResponse.status).toBe(200);
    expect(await departmentResponse.json()).toEqual({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      id: created.id,
      [ENTERPRISE]: { department: 'Tour Operations' },
    });

    const managerListResponse = await fixture.send(
      `/scim/v2/Users?attributes=${encodeURIComponent(`${ENTERPRISE}:manager.value`)}`,
      { token: 'workforce-token' },
    );
    expect(managerListResponse.status).toBe(200);
    expect(await managerListResponse.json()).toMatchObject({
      totalResults: 1,
      Resources: [
        {
          schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
          id: created.id,
          [ENTERPRISE]: { manager: { value: '26118915' } },
        },
      ],
    });

    const excludedManagerValueResponse = await getWorkforce(
      fixture,
      created.id,
      `?excludedAttributes=${encodeURIComponent(`${ENTERPRISE}:manager.value`)}`,
    );
    expect(excludedManagerValueResponse.status).toBe(200);
    const excludedManagerValue = await excludedManagerValueResponse.json<SCIMUserResponse>();
    expect(excludedManagerValue[ENTERPRISE]?.manager).toEqual({ $ref: BJENSEN_MANAGER_REF });

    const [workforceRow] = (await persisted.scimUsers()).filter((user) => user.connectionId === 'workforce');
    if (!workforceRow) throw new Error('Expected workforce SCIM User');
    expect(JSON.parse(workforceRow.serializedAttributes)).toMatchObject({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      name: ENTERPRISE_BJENSEN.name,
      emails: ENTERPRISE_BJENSEN.emails,
      phoneNumbers: ENTERPRISE_BJENSEN.phoneNumbers,
      enterprise: { employeeNumber: '701984', manager: { value: '26118915' } },
    });
    expect(workforceRow).toMatchObject({ displayName: 'Babs Jensen', primaryEmail: 'bjensen@example.com' });
    expect(await rows('account')).toEqual([]);
    const users = await persisted.users();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      id: workforceRow.userId,
      email: 'bjensen@example.com',
      name: 'Babs Jensen',
    });
    expect(JSON.stringify(users)).not.toContain('employeeNumber');

    const patchResponse = await fixture.send(
      `/scim/v2/Users/${encodeURIComponent(created.id)}?attributes=${encodeURIComponent(`${ENTERPRISE}:department`)}`,
      {
        method: 'PATCH',
        token: 'workforce-token',
        body: {
          schemas: [SCIM_PATCH_SCHEMA],
          Operations: [{ op: 'replace', path: 'displayName', value: 'Barbara J. Jensen' }],
        },
      },
    );
    const patchBody: unknown = await patchResponse.json();
    expect({ status: patchResponse.status, body: patchBody }).toMatchObject({ status: 200 });
    expect(patchBody).toEqual({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      id: created.id,
      [ENTERPRISE]: { department: 'Tour Operations' },
    });
    expect(await storedAttributes(workforceRow.id)).toMatchObject({
      name: ENTERPRISE_BJENSEN.name,
      emails: ENTERPRISE_BJENSEN.emails,
      enterprise: {
        department: 'Tour Operations',
        manager: { value: '26118915', $ref: BJENSEN_MANAGER_REF },
      },
    });
  });

  it('tenant-scopes and replaces a Microsoft-style Enterprise User through HTTP', async () => {
    const fixture = await createEnterpriseFixture();
    const created = await createWorkforceUser(fixture, ENTERPRISE_BJENSEN);

    const wrongTenantResponse = await fixture.send(`/scim/v2/Users/${encodeURIComponent(created.id)}`, {
      token: 'partners-token',
    });
    expect(wrongTenantResponse.status).toBe(404);

    const partnerResponse = await fixture.send('/scim/v2/Users', {
      method: 'POST',
      token: 'partners-token',
      body: {
        schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
        userName: 'partner-bjensen@example.com',
        externalId: '701984',
      },
    });
    expect(partnerResponse.status).toBe(201);
    const partner = await partnerResponse.json<SCIMUserResponse>();
    expect(partner).toMatchObject({ schemas: [SCIM_USER_SCHEMA, ENTERPRISE], externalId: '701984' });
    expect(partner).not.toHaveProperty(ENTERPRISE);
    const partnerGetResponse = await fixture.send(`/scim/v2/Users/${encodeURIComponent(partner.id)}`, {
      token: 'partners-token',
    });
    expect(partnerGetResponse.status).toBe(200);
    const declaredOnlyPartner = await partnerGetResponse.json<SCIMUserResponse>();
    expect(declaredOnlyPartner.schemas).toEqual([SCIM_USER_SCHEMA, ENTERPRISE]);
    expect(declaredOnlyPartner).not.toHaveProperty(ENTERPRISE);
    expect(await persisted.scimUsers()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ connectionId: 'workforce', externalId: '701984' }),
        expect.objectContaining({ connectionId: 'partners', externalId: '701984' }),
      ]),
    );

    const replaceResponse = await fixture.send(`/scim/v2/Users/${encodeURIComponent(created.id)}`, {
      method: 'PUT',
      token: 'workforce-token',
      body: {
        schemas: [SCIM_USER_SCHEMA],
        userName: 'bjensen@example.com',
        externalId: '701984',
        displayName: 'Barbara Jensen',
        name: { formatted: 'Barbara Jensen', givenName: 'Barbara', familyName: 'Jensen' },
        emails: [{ value: 'bjensen@example.com', type: 'work', primary: true }],
        active: true,
      },
    });
    expect(replaceResponse.status).toBe(200);
    const replaced = await replaceResponse.json<SCIMUserResponse>();
    expect(replaced).toMatchObject({
      schemas: [SCIM_USER_SCHEMA],
      displayName: 'Barbara Jensen',
      name: { formatted: 'Barbara Jensen', givenName: 'Barbara', familyName: 'Jensen' },
    });
    expect(replaced).not.toHaveProperty(ENTERPRISE);
    expect(replaced).not.toHaveProperty('title');
    expect(replaced).not.toHaveProperty('phoneNumbers');
    expect(await storedAttributes(created.id)).toEqual({
      schemas: [SCIM_USER_SCHEMA],
      name: { formatted: 'Barbara Jensen', givenName: 'Barbara', familyName: 'Jensen' },
      emails: [{ value: 'bjensen@example.com', type: 'work', primary: true }],
    });
  });
});
