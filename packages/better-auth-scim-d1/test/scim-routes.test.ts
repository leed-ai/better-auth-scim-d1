// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth, scimHeaders } from './support/auth.ts';
import { connection, GROUP_SCHEMA, PATCH_SCHEMA, USER_SCHEMA } from './support/projection.ts';

const TOKEN = 'routes-token';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
const SEARCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:SearchRequest';
const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

async function createRoutesAuth() {
  const instance = await createTestAuth({ connections: [connection('workforce', TOKEN)] });
  const send = async (method: string, path: string, body?: unknown) =>
    await instance.request(`/scim/v2${path}`, {
      method,
      headers: scimHeaders(TOKEN),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { ...instance, send };
}

describe('SCIM routing errors', () => {
  it('answers 405 with Allow for a method a SCIM endpoint does not serve', async () => {
    const { send } = await createRoutesAuth();
    for (const [method, path, allow] of [
      ['POST', '/ServiceProviderConfig', 'GET'],
      ['DELETE', '/Schemas', 'GET'],
      ['PATCH', `/ResourceTypes/User`, 'GET'],
      ['DELETE', '/Users', 'GET, POST'],
      ['POST', '/Groups/some-id', 'DELETE, GET, PATCH, PUT'],
    ] as const) {
      const response = await send(method, path, method === 'DELETE' ? undefined : {});
      expect({ path, status: response.status }).toEqual({ path, status: 405 });
      expect(response.headers.get('allow')).toBe(allow);
      expect(await response.json()).toMatchObject({ schemas: [ERROR_SCHEMA], status: '405' });
    }
  });

  it('answers a SCIM 404 for a path no endpoint serves', async () => {
    const { send } = await createRoutesAuth();
    const response = await send('GET', '/9f6c1b7e-unknown');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/scim+json');
    expect(await response.json()).toMatchObject({ schemas: [ERROR_SCHEMA], status: '404' });
  });

  it('answers 501 for root search, Bulk and /Me', async () => {
    const { send } = await createRoutesAuth();
    for (const [method, path] of [
      ['POST', '/.search'],
      ['POST', '/Bulk'],
      ['GET', '/Me'],
    ] as const) {
      const response = await send(method, path, method === 'GET' ? undefined : { schemas: [SEARCH_SCHEMA] });
      expect({ path, status: response.status }).toEqual({ path, status: 501 });
      expect(await response.json()).toMatchObject({ schemas: [ERROR_SCHEMA], status: '501' });
    }
  });
});

describe('POST /.search on a resource type', () => {
  it('answers the same ListResponse as the GET query', async () => {
    const { send } = await createRoutesAuth();
    await send('POST', '/Users', { schemas: [USER_SCHEMA], userName: 'ada@example.com', displayName: 'Ada' });
    await send('POST', '/Users', { schemas: [USER_SCHEMA], userName: 'grace@example.com' });
    await send('POST', '/Groups', { schemas: [GROUP_SCHEMA], displayName: 'Engineering' });
    const users = await send('POST', '/Users/.search', {
      schemas: [SEARCH_SCHEMA],
      filter: 'userName eq "ada@example.com"',
      attributes: ['userName'],
      startIndex: 1,
      count: 10,
    });
    expect(users.status).toBe(200);
    const body = await users.json<{ totalResults: number; Resources: Record<string, unknown>[] }>();
    expect(body.totalResults).toBe(1);
    expect(body.Resources[0]).toMatchObject({ userName: 'ada@example.com' });
    expect(body.Resources[0]).not.toHaveProperty('displayName');
    const groups = await send('POST', '/Groups/.search', {
      schemas: [SEARCH_SCHEMA],
      excludedAttributes: ['members'],
    });
    expect(await groups.json()).toMatchObject({
      totalResults: 1,
      Resources: [{ displayName: 'Engineering' }],
    });
  });

  it('rejects a body that is not a search request', async () => {
    const { send } = await createRoutesAuth();
    for (const body of [{ filter: 'userName pr' }, { schemas: [SEARCH_SCHEMA], count: 'ten' }]) {
      const response = await send('POST', '/Users/.search', body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ scimType: 'invalidValue' });
    }
  });
});

describe('PATCH of the whole Enterprise User extension', () => {
  it('accepts a value that declares the extension schema itself', async () => {
    const { send } = await createRoutesAuth();
    const created = await (
      await send('POST', '/Users', { schemas: [USER_SCHEMA], userName: 'ada@example.com' })
    ).json<{ id: string }>();
    const response = await send('PATCH', `/Users/${created.id}`, {
      schemas: [PATCH_SCHEMA],
      Operations: [
        {
          op: 'add',
          path: ENTERPRISE,
          value: { schemas: [ENTERPRISE], employeeNumber: '42', department: 'R&D' },
        },
      ],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      [ENTERPRISE]: { employeeNumber: '42', department: 'R&D' },
    });
  });
});
