// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-read-limits.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { SCIM_MAX_GROUP_MEMBERS } from '../src/group-schemas.ts';
import {
  createGroupFixture,
  GROUP_SCHEMA,
  grantCountOf,
  grantTotals,
  memberIdsOf,
  seedGroupsWithMember,
  seedProvisionedIdentities,
} from './support/group-fixture.ts';
import { testDatabase } from './support/database.ts';

const ADMIN_GROUP = 'Admins';

async function createFixture() {
  return await createGroupFixture({
    projection: {
      roles: {
        map: ({ source }) => (source.displayName.startsWith(ADMIN_GROUP) ? ['admin'] : []),
        exists: ({ role }) => role === 'admin',
      },
      reconcileUser: () => undefined,
    },
  });
}

/** Links one Better Auth user to `count` more SCIM Users, one in each of `count` other connections. */
async function seedLinksThroughConnections(scimUserId: string, count: number): Promise<void> {
  await testDatabase()
    .prepare(
      "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?) INSERT INTO scim_user (id, connection_id, provisioning_domain_id, user_id, user_name, user_name_key, external_id, primary_email, email_values, work_email_values, display_name, display_name_key, attributes, active, order_key, created_at, updated_at) SELECT 'seeded-scim-user-' || i, 'seeded-connection-' || i, u.provisioning_domain_id, u.user_id, u.user_name, u.user_name_key, NULL, u.primary_email, u.email_values, u.work_email_values, u.display_name, u.display_name_key, u.attributes, 1, 'seeded-order-' || i, u.created_at, u.updated_at FROM n, scim_user u WHERE u.id = ?",
    )
    .bind(count, scimUserId)
    .run();
}

/**
 * Upstream ran these against an adapter that refused statements with more than 999 bound
 * variables. Every set-valued statement here binds one JSON array, so the same writes run on D1.
 */
describe('SCIM Group writes and role mapping at the member and Group limits', () => {
  it('applies full Group writes with the maximum number of members', async () => {
    const fixture = await createFixture();
    const members = (await seedProvisionedIdentities(SCIM_MAX_GROUP_MEMBERS, 'member')).map((value) => ({
      value,
    }));
    const group = await fixture.api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering', members },
      headers: fixture.headers,
    });
    expect(await memberIdsOf(group.id)).toHaveLength(SCIM_MAX_GROUP_MEMBERS);
    for (const op of ['remove', 'add'] as const) {
      await fixture.patchMembers(
        group.id,
        op,
        members.map((member) => member.value),
      );
    }
    expect(await memberIdsOf(group.id)).toHaveLength(SCIM_MAX_GROUP_MEMBERS);
    await fixture.api.replaceSCIMGroup({
      params: { groupId: group.id },
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering', members: [] },
      headers: fixture.headers,
    });
    expect(await memberIdsOf(group.id)).toEqual([]);
  });

  it('maps, removes and restores the roles of a User in 1001 Groups', async () => {
    const fixture = await createFixture();
    const user = await fixture.createUser('user-0@example.com');
    await fixture.createGroup(`${ADMIN_GROUP} 0`, [user.id]);
    await seedGroupsWithMember(999, 'seeded', `${ADMIN_GROUP} seeded`, user.id);
    await fixture.createGroup(`${ADMIN_GROUP} last`, [user.id]);
    expect(await grantCountOf(user.id, 'admin')).toBe(1001);
    await fixture.setActive(user.id, false);
    expect(await grantCountOf(user.id, 'admin')).toBe(0);
    await fixture.setActive(user.id, true);
    expect(await grantCountOf(user.id, 'admin')).toBe(1001);
  });

  it('maps, removes and restores the roles of a User linked through 1001 connections', async () => {
    const fixture = await createFixture();
    const user = await fixture.createUser('user-0@example.com');
    await fixture.createGroup(`${ADMIN_GROUP} 0`, [user.id]);
    await seedLinksThroughConnections(user.id, 1000);
    await seedGroupsWithMember(
      1,
      'seeded',
      `${ADMIN_GROUP} seeded`,
      'seeded-scim-user-999',
      'seeded-connection-999',
    );
    await fixture.createGroup(`${ADMIN_GROUP} last`, [user.id]);
    expect(await grantCountOf(user.id, 'admin')).toBe(2);
    expect((await grantTotals('admin')).grants).toBe(3);
    await fixture.setActive(user.id, false);
    expect(await grantCountOf(user.id, 'admin')).toBe(0);
    await fixture.setActive(user.id, true);
    expect(await grantCountOf(user.id, 'admin')).toBe(2);
    expect((await grantTotals('admin')).grants).toBe(3);
  });
});
