// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-read-limits.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  createGroupFixture,
  GROUP_SCHEMA,
  type GroupFixture,
  grantCountOf,
  grantTotals,
  memberIdsOf,
  seedGroupsWithMember,
  seedProvisionedIdentities,
} from './support/group-fixture.ts';
import { persisted } from './support/persisted.ts';

const ADMIN_GROUP = 'Admins';

async function createFixture(defaultFindManyLimit?: number) {
  return await createGroupFixture(
    {
      projection: {
        roles: {
          map: ({ source }) => (source.displayName.startsWith(ADMIN_GROUP) ? ['admin'] : []),
          exists: ({ role }) => role === 'admin',
        },
        reconcileUser: () => undefined,
      },
    },
    defaultFindManyLimit === undefined ? {} : { advanced: { database: { defaultFindManyLimit } } },
  );
}

async function createGroupGrownPast100(fixture: GroupFixture, displayName: string) {
  const userIds = await seedProvisionedIdentities(150, 'grown');
  const group = await fixture.createGroup(displayName, userIds.slice(0, 100));
  await fixture.patchMembers(group.id, 'add', userIds.slice(100));
  return { group, userIds };
}

async function createUserInAdminGroups(fixture: GroupFixture, groupCount: number) {
  const user = await fixture.createUser('user-0@example.com');
  if (groupCount > 1) await seedGroupsWithMember(groupCount - 1, 'seeded-admin', ADMIN_GROUP, user.id);
  await fixture.createGroup(`${ADMIN_GROUP} ${groupCount - 1}`, [user.id]);
  return user.id;
}

const sorted = (ids: readonly (string | undefined)[]) =>
  ids.toSorted((a, b) => String(a).localeCompare(String(b)));

describe('SCIM Group writes and role mapping past the default findMany limit', () => {
  it('creates a Group with 150 members', async () => {
    const fixture = await createFixture();
    const userIds = await seedProvisionedIdentities(150, 'members');
    const group = await fixture.createGroup('Engineering', userIds);
    expect(await memberIdsOf(group.id)).toEqual(sorted(userIds));
  });

  it('returns all members of a Group grown past 100', async () => {
    const fixture = await createFixture();
    const { group, userIds } = await createGroupGrownPast100(fixture, 'Engineering');
    const resource = await fixture.api.getSCIMGroup({
      params: { groupId: group.id },
      headers: fixture.headers,
    });
    const list = await fixture.api.listSCIMGroups({ query: {}, headers: fixture.headers });
    const memberIds = (members?: { value?: string }[]) =>
      sorted((members ?? []).map((member) => member.value));
    expect(memberIds(resource.members)).toEqual(sorted(userIds));
    expect(memberIds(list.Resources[0]?.members)).toEqual(sorted(userIds));
  });

  it('removes the members a replace leaves out of a Group grown past 100', async () => {
    const fixture = await createFixture();
    const { group, userIds } = await createGroupGrownPast100(fixture, 'Engineering');
    const kept = userIds.slice(0, 100);
    await fixture.api.replaceSCIMGroup({
      params: { groupId: group.id },
      body: {
        schemas: [GROUP_SCHEMA],
        displayName: 'Engineering',
        members: kept.map((value) => ({ value })),
      },
      headers: fixture.headers,
    });
    expect(await memberIdsOf(group.id)).toEqual(sorted(kept));
  });

  it('removes the members a PATCH replace leaves out of a Group grown past 100', async () => {
    const fixture = await createFixture();
    const { group, userIds } = await createGroupGrownPast100(fixture, 'Engineering');
    const kept = userIds.slice(0, 100);
    await fixture.patchMembers(group.id, 'replace', kept);
    expect(await memberIdsOf(group.id)).toEqual(sorted(kept));
  });

  it('removes 150 members in one PATCH', async () => {
    const fixture = await createFixture();
    const { group, userIds } = await createGroupGrownPast100(fixture, 'Engineering');
    await fixture.patchMembers(group.id, 'remove', userIds);
    expect(await memberIdsOf(group.id)).toEqual([]);
  });

  it('removes the mapped role of every member when a 150-member Group is deleted', async () => {
    const fixture = await createFixture();
    const { group } = await createGroupGrownPast100(fixture, ADMIN_GROUP);
    expect((await grantTotals('admin')).users).toBe(150);
    await fixture.api.deleteSCIMGroup({ params: { groupId: group.id }, headers: fixture.headers });
    // The delete reprojects the first 50 members in its own batch and leaves the rest pending.
    expect((await grantTotals('admin')).users).toBe(100);
    expect(await fixture.processPendingProjection()).toEqual([50, 50]);
    expect((await grantTotals('admin')).users).toBe(0);
  });

  it('maps the role of members who are also in two other Groups', async () => {
    const fixture = await createFixture();
    const userIds = await seedProvisionedIdentities(50, 'teams');
    await fixture.createGroup('Team A', userIds);
    await fixture.createGroup('Team B', userIds);
    await fixture.createGroup(ADMIN_GROUP, userIds);
    expect((await grantTotals('admin')).users).toBe(50);
  });

  it('maps a role from each of the 102 Groups a User is in', async () => {
    const fixture = await createFixture();
    const userId = await createUserInAdminGroups(fixture, 102);
    expect(await grantCountOf(userId, 'admin')).toBe(102);
  });

  it('removes and restores the 102 roles of a User who is deactivated and reactivated', async () => {
    const fixture = await createFixture();
    const userId = await createUserInAdminGroups(fixture, 102);
    await fixture.setActive(userId, false);
    expect(await grantCountOf(userId, 'admin')).toBe(0);
    await fixture.setActive(userId, true);
    expect(await grantCountOf(userId, 'admin')).toBe(102);
  });

  it('marks all 102 Groups of a deleted User as modified', async () => {
    const fixture = await createFixture();
    const userId = await createUserInAdminGroups(fixture, 102);
    await fixture.database.prepare("UPDATE scim_group SET updated_at = '1970-01-01T00:00:00.000Z'").run();
    await fixture.api.deleteSCIMUser({ params: { userId }, headers: fixture.headers });
    const groups = await persisted.scimGroups();
    expect(groups).toHaveLength(102);
    expect(
      groups.filter((group) => group['updatedAt'] instanceof Date && group['updatedAt'].getTime() === 0),
    ).toEqual([]);
  });

  it('maps the role of every member when the default findMany limit is 10', async () => {
    const fixture = await createFixture(10);
    const userIds = await seedProvisionedIdentities(20, 'limited');
    await fixture.createGroup(ADMIN_GROUP, userIds);
    expect((await grantTotals('admin')).users).toBe(20);
  });

  it('maps a role from each of 12 Groups a User is in when the default findMany limit is 10', async () => {
    const fixture = await createFixture(10);
    const userId = await createUserInAdminGroups(fixture, 12);
    expect(await grantCountOf(userId, 'admin')).toBe(12);
  });
});
