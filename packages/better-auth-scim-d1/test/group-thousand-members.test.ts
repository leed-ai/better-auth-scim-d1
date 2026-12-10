// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import { SCIM_MAX_GROUP_MEMBERS } from '../src/group-schemas.ts';
import { rows } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import {
  createGroupFixture,
  GROUP_PATCH_SCHEMA,
  grantTotals,
  memberIdsOf,
  seedProvisionedIdentities,
} from './support/group-fixture.ts';
import { persisted } from './support/persisted.ts';

const MEMBERS = SCIM_MAX_GROUP_MEMBERS;

/**
 * A Group fixture whose projection maps every Group to the `member` role and keeps an application
 * table in step, one statement per user, so a large Group change carries a realistic batch. The
 * whole suite runs under the D1 limit harness, which fails any statement D1 would refuse.
 */
async function createLargeGroupFixture() {
  const reconciled: string[] = [];
  const fixture = await createGroupFixture({
    projection: {
      roles: { map: () => ['member'], exists: () => true },
      reconcileUser: (state, { database }) => {
        reconciled.push(state.userId);
        return [
          database
            .prepare(
              'INSERT INTO app_access (user_id, roles) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET roles = excluded.roles',
            )
            .bind(state.userId, state.grants.map((grant) => grant.role).join(',')),
        ];
      },
    },
  });
  await testDatabase()
    .prepare('CREATE TABLE app_access (user_id TEXT PRIMARY KEY, roles TEXT NOT NULL)')
    .run();
  return { ...fixture, reconciled };
}

/**
 * A long id prefix, as an application with long Better Auth ids would have: 2,000 such ids bound as
 * one JSON list make a statement over D1's 100 KB, so the plugin has to split it.
 */
const LONG = 'x'.repeat(40);

/** The default number of users a request reprojects in its own batch; the rest are left pending. */
const INLINE = 50;

const pendingCount = async () => (await rows('scim_projection_pending')).length;

const withRole = async () =>
  (await rows<{ roles: string }>('app_access')).filter((row) => row.roles === 'member').length;

describe(`a Group of ${MEMBERS} members within D1's statement limits`, () => {
  it('is created and deleted in one request each, its projection paged', async () => {
    const fixture = await createLargeGroupFixture();
    const members = await seedProvisionedIdentities(MEMBERS, 'large');
    const group = await fixture.createGroup('Everyone', members);
    expect(await memberIdsOf(group.id)).toHaveLength(MEMBERS);
    expect(await grantTotals('member')).toEqual({ users: INLINE, grants: INLINE });
    expect(await pendingCount()).toBe(MEMBERS - INLINE);
    expect(await fixture.processPendingProjection()).toHaveLength((MEMBERS - INLINE) / INLINE);
    expect(await grantTotals('member')).toEqual({ users: MEMBERS, grants: MEMBERS });
    expect(await withRole()).toBe(MEMBERS);

    await fixture.api.deleteSCIMGroup({ params: { groupId: group.id }, headers: fixture.headers });
    expect(await persisted.scimGroupMembers()).toEqual([]);
    expect(await pendingCount()).toBe(MEMBERS - INLINE);
    await fixture.processPendingProjection();
    expect(await pendingCount()).toBe(0);
    expect(await grantTotals('member')).toEqual({ users: 0, grants: 0 });
    expect(await withRole()).toBe(0);
    expect(await persisted.guards()).toEqual([]);
  });

  it(`takes a PATCH that removes ${MEMBERS} members and adds ${MEMBERS} others`, async () => {
    const fixture = await createLargeGroupFixture();
    const before = await seedProvisionedIdentities(MEMBERS, `before-${LONG}`);
    const after = await seedProvisionedIdentities(MEMBERS, `after-${LONG}`);
    const group = await fixture.createGroup('Everyone', before);
    await fixture.processPendingProjection();
    await fixture.api.patchSCIMGroup({
      params: { groupId: group.id },
      body: {
        schemas: [GROUP_PATCH_SCHEMA],
        Operations: [
          { op: 'remove', path: 'members', value: before.map((value) => ({ value })) },
          { op: 'add', path: 'members', value: after.map((value) => ({ value })) },
        ],
      },
      headers: fixture.headers,
    });
    expect(await memberIdsOf(group.id)).toEqual(after.toSorted());
    expect(await pendingCount()).toBe(2 * MEMBERS - INLINE);
    await fixture.processPendingProjection();
    expect(await grantTotals('member')).toEqual({ users: MEMBERS, grants: MEMBERS });
    const granted = await testDatabase()
      .prepare("SELECT COUNT(*) AS n FROM scim_projection_grant WHERE scim_user_id LIKE 'after-%'")
      .first<{ n: number }>();
    expect(granted?.n).toBe(MEMBERS);
    expect(await withRole()).toBe(MEMBERS);
    expect((await rows('app_access')).length).toBe(2 * MEMBERS);
    expect(await persisted.guards()).toEqual([]);
  });
});
