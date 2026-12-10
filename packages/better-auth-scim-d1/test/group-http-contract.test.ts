// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-http-contract.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth, scimHeaders } from './support/auth.ts';
import {
  CONTRACT_ENTERPRISE_SCHEMA,
  CONTRACT_PATCH_SCHEMA,
  scimErrorOf,
  scimErrorShape,
} from './support/contract-http.ts';

const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const ENTRA_LEGACY_GROUP_SCHEMA = 'http://schemas.microsoft.com/2006/11/ResourceManagement/ADSCIM/2.0/Group';
const GRAPH_GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:extension:Microsoft:Entra:2.0:Group';
const UNKNOWN_GROUP_SCHEMA = 'urn:example:params:scim:schemas:extension:2.0:Group';
const headers = scimHeaders('active-scim-token');

async function createSCIMAuth(acceptLegacyGroupSchema = false) {
  const instance = await createTestAuth({
    connections: [
      { id: 'workforce', credentials: [{ type: 'bearer', id: 'active', token: 'active-scim-token' }] },
    ],
    ...(acceptLegacyGroupSchema
      ? { compatibility: { microsoftEntra: { acceptLegacyGroupSchema: true } } }
      : {}),
  });
  const send = async (method: string, path: string, body?: unknown) =>
    await instance.request(`/scim/v2/Groups${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { ...instance, send };
}

const INVALID_VALUE = scimErrorShape(400, 'invalidValue');

describe('SCIM Group HTTP contract', () => {
  it('rejects an unsupported Group extension schema', async () => {
    const { send } = await createSCIMAuth();
    expect(
      await scimErrorOf(
        await send('POST', '', {
          schemas: [GROUP_SCHEMA, UNKNOWN_GROUP_SCHEMA],
          displayName: 'Engineering',
          [UNKNOWN_GROUP_SCHEMA]: { code: 'engineering' },
        }),
      ),
    ).toEqual(INVALID_VALUE);
  });

  it('accepts the exact classic Entra Group marker only on enabled POST ingress', async () => {
    const { send } = await createSCIMAuth(true);
    const createResponse = await send('POST', '', {
      schemas: [GROUP_SCHEMA, ENTRA_LEGACY_GROUP_SCHEMA],
      externalId: '73f7f508-4e50-4b7f-ba50-0cdbf0638d95',
      displayName: 'Marketing',
      members: [],
      meta: { resourceType: 'Group' },
    });
    expect(createResponse.status).toBe(201);
    const created = await createResponse.json<Record<string, unknown>>();
    expect(created['schemas']).toEqual([GROUP_SCHEMA]);
    expect(created['meta']).toMatchObject({
      resourceType: 'Group',
      location: expect.stringMatching(/\/scim\/v2\/Groups\/[^/]+$/u),
    });
    expect(JSON.stringify(created)).not.toContain(ENTRA_LEGACY_GROUP_SCHEMA);
    const id = encodeURIComponent(String(created['id']));
    const fetched = await send('GET', `/${id}`);
    expect(fetched.status).toBe(200);
    expect(JSON.stringify(await fetched.json())).not.toContain(ENTRA_LEGACY_GROUP_SCHEMA);
    expect(
      await scimErrorOf(
        await send('PUT', `/${id}`, {
          schemas: [GROUP_SCHEMA, ENTRA_LEGACY_GROUP_SCHEMA],
          displayName: 'Marketing',
        }),
      ),
    ).toEqual(INVALID_VALUE);
    const rename = { op: 'Replace', path: 'displayName', value: 'Marketing leaders' };
    expect(
      await scimErrorOf(
        await send('PATCH', `/${id}`, {
          schemas: [CONTRACT_PATCH_SCHEMA, ENTRA_LEGACY_GROUP_SCHEMA],
          Operations: [rename],
        }),
      ),
    ).toEqual(INVALID_VALUE);
    expect(
      await scimErrorOf(
        await send('PUT', `/${id}`, {
          schemas: [GROUP_SCHEMA],
          displayName: 'Marketing',
          [ENTRA_LEGACY_GROUP_SCHEMA]: {},
        }),
      ),
    ).toEqual(INVALID_VALUE);
    expect(
      await scimErrorOf(
        await send('PATCH', `/${id}`, {
          schemas: [CONTRACT_PATCH_SCHEMA],
          Operations: [rename],
          [ENTRA_LEGACY_GROUP_SCHEMA]: {},
        }),
      ),
    ).toEqual(INVALID_VALUE);
  });

  it('rejects disabled, attributed, duplicate, unknown, and Graph Group schema markers', async () => {
    const disabled = await createSCIMAuth();
    expect(
      await scimErrorOf(
        await disabled.send('POST', '', {
          schemas: [GROUP_SCHEMA, ENTRA_LEGACY_GROUP_SCHEMA],
          displayName: 'Disabled compatibility',
        }),
      ),
    ).toEqual(INVALID_VALUE);
    const enabled = await createSCIMAuth(true);
    for (const body of [
      {
        schemas: [GROUP_SCHEMA, ENTRA_LEGACY_GROUP_SCHEMA],
        displayName: 'Attributed marker',
        [ENTRA_LEGACY_GROUP_SCHEMA]: { department: 'Marketing' },
      },
      {
        schemas: [GROUP_SCHEMA, ENTRA_LEGACY_GROUP_SCHEMA, ENTRA_LEGACY_GROUP_SCHEMA],
        displayName: 'Duplicate marker',
      },
      { schemas: [GROUP_SCHEMA, UNKNOWN_GROUP_SCHEMA], displayName: 'Unknown extension' },
      { schemas: [GROUP_SCHEMA, GRAPH_GROUP_SCHEMA], displayName: 'Graph extension' },
    ]) {
      expect(await scimErrorOf(await enabled.send('POST', '', body))).toEqual(INVALID_VALUE);
    }
    expect((await enabled.send('GET', '')).status).toBe(200);
  });

  it('rejects the User-only Enterprise schema on a Group resource', async () => {
    const { send } = await createSCIMAuth();
    expect(
      await scimErrorOf(
        await send('POST', '', {
          schemas: [GROUP_SCHEMA, CONTRACT_ENTERPRISE_SCHEMA],
          displayName: 'Engineering',
          [CONTRACT_ENTERPRISE_SCHEMA]: { department: 'Engineering' },
        }),
      ),
    ).toEqual(INVALID_VALUE);
  });

  it('returns noTarget for a pathless Group remove', async () => {
    const { send } = await createSCIMAuth();
    const created = await (
      await send('POST', '', { schemas: [GROUP_SCHEMA], displayName: 'Engineering' })
    ).json<{
      id: string;
    }>();
    const response = await send('PATCH', `/${encodeURIComponent(created.id)}`, {
      schemas: [CONTRACT_PATCH_SCHEMA],
      Operations: [{ op: 'remove' }],
    });
    expect(await scimErrorOf(response)).toEqual(scimErrorShape(400, 'noTarget'));
  });
});
