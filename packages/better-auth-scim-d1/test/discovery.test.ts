// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/discovery.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { BASE_URL, createTestAuth, scimHeaders } from './support/auth.ts';

const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

async function createDiscoveryTestAuth() {
  return await createTestAuth({ authentication: { verifyBearerToken: () => null } });
}

describe('SCIM discovery', () => {
  it('describes supported protocol capabilities without an organization dependency', async () => {
    const { api } = await createDiscoveryTestAuth();
    const config = await api.getSCIMServiceProviderConfig();
    expect(config).toMatchObject({
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 100 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [expect.objectContaining({ type: 'oauthbearertoken', primary: true })],
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      meta: {
        resourceType: 'ServiceProviderConfig',
        location: `${BASE_URL}/api/auth/scim/v2/ServiceProviderConfig`,
      },
    });
    expect(JSON.stringify(config)).not.toContain('organization');
  });

  it('returns supported schemas and resource types as SCIM ListResponses', async () => {
    const { api } = await createDiscoveryTestAuth();
    const [schemas, resourceTypes] = await Promise.all([api.getSCIMSchemas(), api.getSCIMResourceTypes()]);
    expect(schemas).toMatchObject({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: 3,
      startIndex: 1,
      itemsPerPage: 3,
    });
    expect(schemas.Resources.map((schema) => schema.id)).toEqual([
      'urn:ietf:params:scim:schemas:core:2.0:User',
      'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User',
      'urn:ietf:params:scim:schemas:core:2.0:Group',
    ]);
    expect(resourceTypes).toMatchObject({ totalResults: 2, startIndex: 1, itemsPerPage: 2 });
    expect(
      resourceTypes.Resources.map((resourceType) => ({
        id: resourceType.id,
        endpoint: resourceType.endpoint,
        schema: resourceType.schema,
        ...('schemaExtensions' in resourceType ? { schemaExtensions: resourceType.schemaExtensions } : {}),
      })),
    ).toEqual([
      {
        id: 'User',
        endpoint: '/Users',
        schema: 'urn:ietf:params:scim:schemas:core:2.0:User',
        schemaExtensions: [
          { schema: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User', required: false },
        ],
      },
      { id: 'Group', endpoint: '/Groups', schema: 'urn:ietf:params:scim:schemas:core:2.0:Group' },
    ]);
  });

  it('returns SCIM errors for unknown schema and resource type identifiers', async () => {
    const { api } = await createDiscoveryTestAuth();
    await expect(api.getSCIMSchema({ params: { schemaId: 'unknown' } })).rejects.toMatchObject({
      body: { detail: 'Schema not found', schemas: [ERROR_SCHEMA], status: '404' },
    });
    await expect(api.getSCIMResourceType({ params: { resourceTypeId: 'unknown' } })).rejects.toMatchObject({
      body: { detail: 'Resource type not found', schemas: [ERROR_SCHEMA], status: '404' },
    });
  });

  it('serves discovery over HTTP as application/scim+json without a bearer token', async () => {
    const { request } = await createDiscoveryTestAuth();
    for (const path of [
      '/scim/v2/ServiceProviderConfig',
      '/scim/v2/Schemas',
      '/scim/v2/ResourceTypes',
      '/scim/v2/ResourceTypes/User',
      `/scim/v2/Schemas/${encodeURIComponent('urn:ietf:params:scim:schemas:extension:enterprise:2.0:User')}`,
    ]) {
      const response = await request(path, { headers: { accept: 'application/scim+json' } });
      expect({ path, status: response.status, type: response.headers.get('content-type') }).toEqual({
        path,
        status: 200,
        type: 'application/scim+json',
      });
    }
    const missing = await request('/scim/v2/Schemas/unknown', { headers: scimHeaders('ignored') });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ schemas: [ERROR_SCHEMA], status: '404' });
  });
});
