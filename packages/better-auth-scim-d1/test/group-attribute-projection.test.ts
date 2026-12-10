// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-attribute-projection.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth, scimHeaders } from './support/auth.ts';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const headers = { authorization: 'Bearer test-scim-token' };

async function createFixture() {
  return await createTestAuth({
    connections: [
      { id: 'workforce', credentials: [{ type: 'bearer', id: 'test-scim-token', token: 'test-scim-token' }] },
    ],
  });
}

async function createUserAndGroup() {
  const fixture = await createFixture();
  const user = await fixture.api.createSCIMUser({
    body: {
      schemas: [USER_SCHEMA],
      userName: 'ada@example.com',
      displayName: 'Ada Lovelace',
      name: { givenName: 'Ada', familyName: 'Lovelace' },
    },
    headers,
  });
  const group = await fixture.api.createSCIMGroup({
    body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering', members: [{ value: user.id }] },
    headers,
  });
  return { ...fixture, user, group };
}

describe('SCIM core-schema-qualified Group attribute projection', () => {
  it('projects included and excluded Group attributes on an item', async () => {
    const { api, user, group } = await createUserAndGroup();
    const included = await api.getSCIMGroup({
      params: { groupId: group.id },
      query: { attributes: `${GROUP_SCHEMA}:displayName,${GROUP_SCHEMA}:members.value` },
      headers,
    });
    const excluded = await api.getSCIMGroup({
      params: { groupId: group.id },
      query: { excludedAttributes: `${GROUP_SCHEMA}:members` },
      headers,
    });
    expect(included).toEqual({
      schemas: [GROUP_SCHEMA],
      id: group.id,
      displayName: 'Engineering',
      members: [{ value: user.id }],
    });
    expect(excluded).not.toHaveProperty('members');
    expect(excluded).toHaveProperty('displayName', 'Engineering');
  });

  it('projects included and excluded Group attributes in a collection', async () => {
    const { api, user, group } = await createUserAndGroup();
    const included = await api.listSCIMGroups({
      query: { attributes: `${GROUP_SCHEMA}:members.value` },
      headers,
    });
    const excluded = await api.listSCIMGroups({
      query: { excludedAttributes: `${GROUP_SCHEMA}:displayName` },
      headers,
    });
    expect(included.Resources).toEqual([
      { schemas: [GROUP_SCHEMA], id: group.id, members: [{ value: user.id }] },
    ]);
    expect(excluded.Resources[0]).not.toHaveProperty('displayName');
    expect(excluded.Resources[0]?.members).toEqual([expect.objectContaining({ value: user.id })]);
  });

  it('projects Group creation and replacement responses', async () => {
    const { api } = await createFixture();
    const user = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers,
    });
    const created = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering', members: [{ value: user.id }] },
      query: { attributes: 'displayName' },
      headers,
    });
    const replaced = await api.replaceSCIMGroup({
      params: { groupId: created.id },
      body: { schemas: [GROUP_SCHEMA], displayName: 'Platform Engineering', members: [{ value: user.id }] },
      query: { excludedAttributes: 'members' },
      headers,
    });
    expect(created).toEqual({ schemas: [GROUP_SCHEMA], id: created.id, displayName: 'Engineering' });
    expect(replaced).toMatchObject({
      schemas: [GROUP_SCHEMA],
      id: created.id,
      displayName: 'Platform Engineering',
    });
    expect(replaced).not.toHaveProperty('members');
  });

  it('returns a projected Group when a PATCH requests response attributes', async () => {
    const { request, group } = await createUserAndGroup();
    const response = await request(`/scim/v2/Groups/${group.id}?excludedAttributes=members`, {
      method: 'PATCH',
      headers: scimHeaders('test-scim-token'),
      body: JSON.stringify({
        schemas: [PATCH_SCHEMA],
        Operations: [{ op: 'replace', path: 'displayName', value: 'Platform Engineering' }],
      }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toContain(`/Groups/${group.id}`);
    const body = await response.json();
    expect(body).toMatchObject({
      schemas: [GROUP_SCHEMA],
      id: group.id,
      displayName: 'Platform Engineering',
    });
    expect(body).not.toHaveProperty('members');
  });
});
