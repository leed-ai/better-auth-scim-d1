// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-attribute-projection.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth } from './support/auth.ts';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const headers = { authorization: 'Bearer test-scim-token' };

async function createUser() {
  const instance = await createTestAuth({
    connections: [
      { id: 'workforce', credentials: [{ type: 'bearer', id: 'test-scim-token', token: 'test-scim-token' }] },
    ],
  });
  const user = await instance.api.createSCIMUser({
    body: {
      schemas: [USER_SCHEMA],
      userName: 'ada@example.com',
      displayName: 'Ada Lovelace',
      name: { givenName: 'Ada', familyName: 'Lovelace' },
    },
    headers,
  });
  return { ...instance, user };
}

describe('SCIM core-schema-qualified attribute projection', () => {
  it('projects included and excluded User attributes on an item', async () => {
    const { api, user } = await createUser();
    const included = await api.getSCIMUser({
      params: { userId: user.id },
      query: { attributes: `${USER_SCHEMA}:userName,${USER_SCHEMA}:name.givenName` },
      headers,
    });
    const excluded = await api.getSCIMUser({
      params: { userId: user.id },
      query: { excludedAttributes: `${USER_SCHEMA}:displayName,${USER_SCHEMA}:name.familyName` },
      headers,
    });
    expect(included).toEqual({
      schemas: [USER_SCHEMA],
      id: user.id,
      userName: 'ada@example.com',
      name: { givenName: 'Ada' },
    });
    expect(excluded).not.toHaveProperty('displayName');
    expect(excluded).not.toHaveProperty('name.familyName');
    expect(excluded.name).toMatchObject({ givenName: 'Ada' });
  });

  it('projects included and excluded User attributes in a collection', async () => {
    const { api, user } = await createUser();
    const included = await api.listSCIMUsers({
      query: { attributes: `${USER_SCHEMA}:displayName` },
      headers,
    });
    const excluded = await api.listSCIMUsers({
      query: { excludedAttributes: `${USER_SCHEMA}:name` },
      headers,
    });
    expect(included.Resources).toEqual([
      { schemas: [USER_SCHEMA], id: user.id, displayName: 'Ada Lovelace' },
    ]);
    expect(excluded.Resources[0]).not.toHaveProperty('name');
    expect(excluded.Resources[0]).toMatchObject({
      id: user.id,
      userName: 'ada@example.com',
      displayName: 'Ada Lovelace',
    });
  });

  it('returns a projected resource when a User PATCH requests response attributes', async () => {
    const { request, user } = await createUser();
    const response = await request(`/scim/v2/Users/${user.id}?attributes=displayName`, {
      method: 'PATCH',
      headers: { ...headers, 'content-type': 'application/scim+json' },
      body: JSON.stringify({
        schemas: [PATCH_SCHEMA],
        Operations: [{ op: 'replace', path: 'displayName', value: 'Augusta Ada King' }],
      }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toContain(`/Users/${user.id}`);
    expect(await response.json()).toEqual({
      schemas: [USER_SCHEMA],
      id: user.id,
      displayName: 'Augusta Ada King',
    });
  });
});
