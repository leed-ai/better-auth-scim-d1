// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-active-normalization.test.ts, scim-enterprise-user.test.ts, scim-http-contract.test.ts and packages/test-utils/src/scim-lifecycle.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { BASE_URL, createTestAuth } from './support/auth.ts';
import { at, scimInit, SCIM_ENTERPRISE_USER_SCHEMA, SCIM_USER_SCHEMA } from './support/scim-http.ts';

const TOKEN = 'discovery-token';
const SCIM_GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const LEGACY_ENTRA_GROUP_SCHEMA = 'http://schemas.microsoft.com/2006/11/ResourceManagement/ADSCIM/2.0/Group';

async function createInstance(acceptLegacyGroupSchema = false) {
  const instance = await createTestAuth({
    connections: [{ id: 'workforce', credentials: [{ type: 'bearer', id: TOKEN, token: TOKEN }] }],
    ...(acceptLegacyGroupSchema
      ? { compatibility: { microsoftEntra: { acceptLegacyGroupSchema: true } } }
      : {}),
  });
  const get = async (path: string) => {
    const response = await instance.request(`/scim/v2${path}`, scimInit({ token: TOKEN }));
    const body: unknown = await response.json();
    return { status: response.status, body };
  };
  return { ...instance, get };
}

const resources = (body: unknown): unknown[] => {
  const list = at(body, 'Resources');
  return Array.isArray(list) ? list : [];
};

describe('discovery assertions of the provider compatibility suites', () => {
  it('describes active as a Boolean in the discovered User schema', async () => {
    const { get } = await createInstance();
    const schemas = await get('/Schemas');
    expect(schemas.status).toBe(200);
    const userSchema = resources(schemas.body).find((schema) => at(schema, 'id') === SCIM_USER_SCHEMA);
    const attributes = at(userSchema, 'attributes');
    const active = (Array.isArray(attributes) ? attributes : []).find(
      (attribute: unknown) => at(attribute, 'name') === 'active',
    );
    expect(active).toMatchObject({ name: 'active', type: 'boolean' });
  });

  it('discovers the Enterprise User extension before a Microsoft-style User is provisioned', async () => {
    const { get } = await createInstance();
    const [schemas, enterprise, resourceType] = await Promise.all([
      get('/Schemas'),
      get(`/Schemas/${encodeURIComponent(SCIM_ENTERPRISE_USER_SCHEMA)}`),
      get('/ResourceTypes/User'),
    ]);
    expect([schemas.status, enterprise.status, resourceType.status]).toEqual([200, 200, 200]);
    expect(schemas.body).toMatchObject({ totalResults: 3 });
    expect(resources(schemas.body).map((schema) => at(schema, 'id'))).toContain(SCIM_ENTERPRISE_USER_SCHEMA);
    expect(enterprise.body).toMatchObject({
      id: SCIM_ENTERPRISE_USER_SCHEMA,
      attributes: expect.arrayContaining([
        expect.objectContaining({ name: 'employeeNumber' }),
        expect.objectContaining({ name: 'manager' }),
      ]),
    });
    expect(resourceType.body).toMatchObject({
      id: 'User',
      schema: SCIM_USER_SCHEMA,
      schemaExtensions: [{ schema: SCIM_ENTERPRISE_USER_SCHEMA, required: false }],
    });
  });

  it('never advertises the classic Entra Group marker it accepts on POST', async () => {
    const { request, get } = await createInstance(true);
    const created = await request(
      '/scim/v2/Groups',
      scimInit({
        method: 'POST',
        token: TOKEN,
        body: { schemas: [SCIM_GROUP_SCHEMA, LEGACY_ENTRA_GROUP_SCHEMA], displayName: 'Legacy Entra Group' },
      }),
    );
    expect(created.status).toBe(201);
    expect(at(await created.json(), 'schemas')).toEqual([SCIM_GROUP_SCHEMA]);
    const schemas = await get('/Schemas');
    expect(schemas.status).toBe(200);
    expect(JSON.stringify(schemas.body)).not.toContain(LEGACY_ENTRA_GROUP_SCHEMA);
  });

  it('opens the provisioning lifecycle with ServiceProviderConfig discovery, unauthenticated', async () => {
    const { request } = await createInstance();
    const response = await request('/scim/v2/ServiceProviderConfig', scimInit());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/scim+json');
    expect(await response.json()).toMatchObject({
      patch: { supported: true },
      filter: { supported: true },
      meta: {
        resourceType: 'ServiceProviderConfig',
        location: `${BASE_URL}/api/auth/scim/v2/ServiceProviderConfig`,
      },
    });
  });
});
