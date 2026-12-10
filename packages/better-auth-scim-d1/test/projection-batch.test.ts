// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-projection.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth, rows } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { persisted } from './support/persisted.ts';
import {
  bearer,
  connection,
  DOMAIN,
  GROUP_SCHEMA,
  PATCH_SCHEMA,
  seedProvisionedUsers,
  USER_SCHEMA,
} from './support/projection.ts';

const TOKEN = 'test-scim-token';

/**
 * An application access table the projection writes through returned statements. Its CHECK
 * rejects the role `forbidden`, so a statement for that role fails inside the request's batch.
 */
async function createAccessFixture() {
  const instance = await createTestAuth({
    connections: [connection('workforce', TOKEN)],
    projection: {
      roles: { map: ({ source }) => (source.externalId ? [source.externalId] : []), exists: () => true },
      reconcileUser: (state, context) => [
        context.database
          .prepare(
            'INSERT INTO access (user_id, roles, active) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET roles = excluded.roles, active = excluded.active',
          )
          .bind(state.userId, state.grants.map((grant) => grant.role).join(','), state.active ? 1 : 0),
      ],
    },
  });
  await testDatabase()
    .prepare(
      "CREATE TABLE access (user_id TEXT PRIMARY KEY, roles TEXT NOT NULL CHECK (roles NOT LIKE '%forbidden%'), active INTEGER NOT NULL)",
    )
    .run();
  return instance;
}

describe('SCIM projection statements', () => {
  it('commit with the Group membership change that produced them, or not at all', async () => {
    const { api } = await createAccessFixture();
    const user = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers: bearer(TOKEN),
    });
    const [link] = await persisted.scimUsers();
    expect(await rows('access')).toEqual([{ user_id: link?.userId, roles: '', active: 1 }]);

    const admins = await api.createSCIMGroup({
      body: {
        schemas: [GROUP_SCHEMA],
        displayName: 'Admins',
        externalId: 'admin',
        members: [{ value: user.id }],
      },
      headers: bearer(TOKEN),
    });
    expect(await rows('access')).toEqual([{ user_id: link?.userId, roles: 'admin', active: 1 }]);

    const forbidden = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Forbidden', externalId: 'forbidden' },
      headers: bearer(TOKEN),
    });
    const before = {
      members: await persisted.scimGroupMembers(),
      grants: await persisted.scimGrants(),
      groups: await persisted.scimGroups(),
      subjects: await persisted.scimSubjects(),
    };
    await expect(
      api.patchSCIMGroup({
        params: { groupId: forbidden.id },
        body: {
          schemas: [PATCH_SCHEMA],
          Operations: [{ op: 'add', path: 'members', value: [{ value: user.id }] }],
        },
        headers: bearer(TOKEN),
      }),
    ).rejects.toThrow(/CHECK constraint failed/);
    expect({
      members: await persisted.scimGroupMembers(),
      grants: await persisted.scimGrants(),
      groups: await persisted.scimGroups(),
      subjects: await persisted.scimSubjects(),
    }).toEqual(before);
    expect(await rows('access')).toEqual([{ user_id: link?.userId, roles: 'admin', active: 1 }]);
    expect(await persisted.guards()).toEqual([]);

    await api.patchSCIMGroup({
      params: { groupId: admins.id },
      body: {
        schemas: [PATCH_SCHEMA],
        Operations: [{ op: 'remove', path: `members[value eq "${user.id}"]` }],
      },
      headers: bearer(TOKEN),
    });
    expect(await rows('access')).toEqual([{ user_id: link?.userId, roles: '', active: 1 }]);
    expect(await persisted.scimGrants()).toEqual([]);
  });

  it('bounds explicit domain reconciliation batches and keeps both APIs server-only', async () => {
    const reconciledUserIds: string[] = [];
    const { api } = await createTestAuth({
      connections: [connection('workforce', TOKEN)],
      projection: { reconcileUser: ({ userId }) => void reconciledUserIds.push(userId) },
    });
    await seedProvisionedUsers(51, 'workforce');
    const subjectsBefore = await persisted.scimSubjects();

    const result = await api.reconcileSCIMProjection({ body: { provisioningDomainId: DOMAIN } });
    const serverApi: Record<string, unknown> = api;
    const path = (name: string) => {
      const endpoint = serverApi[name];
      return typeof endpoint === 'function' && 'path' in endpoint ? endpoint.path : undefined;
    };

    expect(result).toEqual({ provisioningDomainId: DOMAIN, reconciledUsers: 51, batches: 2 });
    expect(new Set(reconciledUserIds).size).toBe(51);
    expect(path('reconcileSCIMProjection')).toBeFalsy();
    expect(path('decommissionSCIMConnection')).toBeFalsy();
    expect((await persisted.scimSubjects()).map((subject) => subject['revision'])).toEqual(
      subjectsBefore.map(() => 1),
    );
    expect(await persisted.guards()).toEqual([]);
  });
});
