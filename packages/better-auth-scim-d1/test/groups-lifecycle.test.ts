// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMProjectedUserState } from '../src/hook-types.ts';
import { createTestAuth, rows, scimHeaders } from './support/auth.ts';
import { testDatabase } from './support/database.ts';

const TOKEN = 'groups-token';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

async function setUp() {
  const states: SCIMProjectedUserState[] = [];
  const instance = await createTestAuth({
    connections: [
      {
        id: 'workforce',
        provisioningDomainId: 'acme',
        credentials: [{ type: 'bearer', id: 't', token: TOKEN }],
      },
    ],
    projection: {
      roles: {
        map: ({ source }) =>
          source.externalId === 'admins' ? ['admin'] : source.displayName === 'Readers' ? ['reader'] : [],
        exists: ({ role }) => role === 'admin' || role === 'reader',
      },
      reconcileUser(state, context) {
        states.push(state);
        return [
          context.database
            .prepare('INSERT INTO projection_log (user_id, active, roles) VALUES (?, ?, ?)')
            .bind(state.userId, state.active ? 1 : 0, state.grants.map((grant) => grant.role).join(',')),
        ];
      },
    },
  });
  await testDatabase()
    .prepare('CREATE TABLE projection_log (user_id TEXT, active INTEGER, roles TEXT)')
    .run();
  const send = async (method: string, path: string, body?: unknown) =>
    await instance.request(`/scim/v2${path}`, {
      method,
      headers: scimHeaders(TOKEN),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const createUser = async (userName: string) => {
    const response = await send('POST', '/Users', { schemas: [USER_SCHEMA], userName });
    return (await response.json<{ id: string }>()).id;
  };
  return { ...instance, send, createUser, states };
}

describe('SCIM Group lifecycle', () => {
  it('creates, patches, replaces and deletes a Group, projecting roles in the same batch', async () => {
    const { send, createUser, states } = await setUp();
    const ada = await createUser('ada@example.com');
    const bob = await createUser('bob@example.com');
    const created = await send('POST', '/Groups', {
      schemas: [GROUP_SCHEMA],
      displayName: 'Admins',
      externalId: 'admins',
      members: [{ value: ada }],
    });
    const group = await created.json<{ id: string; members: { value: string }[] }>();
    expect(created.status).toBe(201);
    expect(group.members.map((member) => member.value)).toEqual([ada]);
    expect(states.at(-1)).toMatchObject({ active: true, grants: [{ role: 'admin' }] });
    expect(await rows('scim_projection_grant')).toHaveLength(1);

    const added = await send('PATCH', `/Groups/${group.id}`, {
      schemas: [PATCH_SCHEMA],
      Operations: [{ op: 'Add', path: 'members', value: [{ value: bob }] }],
    });
    expect(added.status).toBe(200);
    expect(await rows('scim_projection_grant')).toHaveLength(2);

    const removed = await send('PATCH', `/Groups/${group.id}`, {
      schemas: [PATCH_SCHEMA],
      Operations: [{ op: 'Remove', path: `members[value eq "${ada}"]` }],
    });
    expect(removed.status).toBe(200);
    expect(await rows<{ scim_user_id: string }>('scim_projection_grant')).toEqual([
      expect.objectContaining({ scim_user_id: bob }),
    ]);

    const renamed = await send('PUT', `/Groups/${group.id}`, {
      schemas: [GROUP_SCHEMA],
      displayName: 'Readers',
      members: [{ value: ada }, { value: bob }],
    });
    expect(renamed.status).toBe(200);
    const roles = await rows<{ role: string }>('scim_projection_grant');
    expect(roles.map((grant) => grant.role)).toEqual(['reader', 'reader']);

    const filtered = await send('GET', `/Groups?filter=${encodeURIComponent('displayName eq "readers"')}`);
    expect(await filtered.json()).toMatchObject({ totalResults: 1 });

    expect((await send('DELETE', `/Groups/${group.id}`)).status).toBe(204);
    expect(await rows('scim_projection_grant')).toEqual([]);
    expect(await rows('scim_group_member')).toEqual([]);
    expect(await rows('scim_request_guard')).toEqual([]);
    const log = await rows<{ roles: string }>('projection_log');
    expect(log.at(-1)?.roles).toBe('');
  });

  it('deleting a User removes its memberships and marks its Groups modified', async () => {
    const { send, createUser } = await setUp();
    const ada = await createUser('ada@example.com');
    const created = await send('POST', '/Groups', {
      schemas: [GROUP_SCHEMA],
      displayName: 'Team',
      members: [{ value: ada }],
    });
    const group = await created.json<{ id: string; meta: { lastModified: string } }>();
    expect((await send('DELETE', `/Users/${ada}`)).status).toBe(204);
    const fetched = await (
      await send('GET', `/Groups/${group.id}`)
    ).json<{ members: unknown[]; meta: { lastModified: string } }>();
    expect(fetched.members).toEqual([]);
    expect(fetched.meta.lastModified >= group.meta.lastModified).toBe(true);
  });
});
