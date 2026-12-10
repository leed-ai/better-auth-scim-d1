// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-read-limits.test.ts and scim-group-cardinality.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { BetterAuthOptions } from 'better-auth';

import { createTestAuth, type TestSCIMOptions } from './auth.ts';
import { testDatabase } from './database.ts';

export const GROUP_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User' as const;
export const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group' as const;
export const GROUP_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp' as const;
export const GROUP_CONNECTION_ID = 'workforce';
const TOKEN = 'test-scim-token';

/**
 * A Better Auth instance with one static connection, `workforce` (its provisioning domain is its id),
 * and helpers that drive Groups through `auth.api` the way upstream's Group tests do.
 */
export async function createGroupFixture(
  scim: Omit<TestSCIMOptions, 'connections'> = {},
  options: Partial<BetterAuthOptions> = {},
) {
  const instance = await createTestAuth(
    {
      connections: [{ id: GROUP_CONNECTION_ID, credentials: [{ type: 'bearer', id: TOKEN, token: TOKEN }] }],
      ...scim,
    },
    { options },
  );
  const { api } = instance;
  const headers = { authorization: `Bearer ${TOKEN}` };
  const createUser = async (userName: string, displayName?: string) =>
    await api.createSCIMUser({
      body: { schemas: [GROUP_USER_SCHEMA], userName, ...(displayName ? { displayName } : {}) },
      headers,
    });
  const createGroup = async (displayName: string, memberIds: readonly string[] = []) =>
    await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName, members: memberIds.map((value) => ({ value })) },
      headers,
    });
  const patchMembers = async (
    groupId: string,
    op: 'add' | 'remove' | 'replace',
    memberIds: readonly string[],
  ) =>
    await api.patchSCIMGroup({
      params: { groupId },
      body: {
        schemas: [GROUP_PATCH_SCHEMA],
        Operations: [{ op, path: 'members', value: memberIds.map((value) => ({ value })) }],
      },
      headers,
    });
  const setActive = async (userId: string, active: boolean) =>
    await api.patchSCIMUser({
      params: { userId },
      body: { schemas: [GROUP_PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: active }] },
      headers,
    });
  /** Processes the connection's pending projection work, page by page, until none is left; returns the pages' sizes. */
  const processPendingProjection = async (provisioningDomainId = GROUP_CONNECTION_ID) => {
    const pages: number[] = [];
    for (;;) {
      const result = await api.processPendingSCIMProjection({ body: { provisioningDomainId } });
      if (result.processedUsers > 0) pages.push(result.processedUsers);
      if (!result.hasMore) return pages;
    }
  };
  return { ...instance, headers, createUser, createGroup, patchMembers, setActive, processPendingProjection };
}

export type GroupFixture = Awaited<ReturnType<typeof createGroupFixture>>;

/** The direct members of a Group, sorted. */
export async function memberIdsOf(groupId: string): Promise<string[]> {
  const { results } = await testDatabase()
    .prepare('SELECT scim_user_id FROM scim_group_member WHERE group_id = ? ORDER BY scim_user_id')
    .bind(groupId)
    .all<{ scim_user_id: string }>();
  return results.map((row) => row.scim_user_id);
}

/** How many grants of a role a SCIM User holds. */
export async function grantCountOf(scimUserId: string, role: string): Promise<number> {
  const row = await testDatabase()
    .prepare('SELECT COUNT(*) AS n FROM scim_projection_grant WHERE scim_user_id = ? AND role = ?')
    .bind(scimUserId, role)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** How many Better Auth users hold at least one grant of a role, and how many grants of it exist. */
export async function grantTotals(role: string): Promise<{ users: number; grants: number }> {
  const row = await testDatabase()
    .prepare(
      'SELECT COUNT(DISTINCT user_id) AS users, COUNT(*) AS grants FROM scim_projection_grant WHERE role = ?',
    )
    .bind(role)
    .first<{ users: number; grants: number }>();
  return { users: row?.users ?? 0, grants: row?.grants ?? 0 };
}

const SEQUENCE = 'WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?)';
const PADDED = "printf('%05d', i)";

/**
 * Seeds `count` provisioned identities with SQL, as an earlier provisioning run would have left
 * them: Better Auth users `<prefix>-user-00000`, ..., each with an active SCIM User
 * `<prefix>-scim-user-00000`, ... of the connection, managing its profile through a subject.
 */
export async function seedProvisionedIdentities(
  count: number,
  prefix: string,
  connectionId = GROUP_CONNECTION_ID,
): Promise<string[]> {
  const database = testDatabase();
  const now = new Date().toISOString();
  const email = `'${prefix}-' || ${PADDED} || '@example.com'`;
  const attributes = `json_object('schemas', json_array('urn:ietf:params:scim:schemas:core:2.0:User'), 'name', json_object('formatted', ${email}), 'emails', json_array(json_object('value', ${email}, 'primary', json('true'))))`;
  await database.batch([
    database
      .prepare(
        `${SEQUENCE} INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) SELECT '${prefix}-user-' || ${PADDED}, ${email}, ${email}, 0, ?, ? FROM n`,
      )
      .bind(count, now, now),
    database
      .prepare(
        `${SEQUENCE} INSERT INTO scim_user (id, connection_id, provisioning_domain_id, user_id, user_name, user_name_key, external_id, primary_email, email_values, work_email_values, display_name, display_name_key, attributes, active, order_key, created_at, updated_at) SELECT '${prefix}-scim-user-' || ${PADDED}, ?, ?, '${prefix}-user-' || ${PADDED}, ${email}, ${email}, NULL, ${email}, '|' || ${email} || '|', '||', ${email}, ${email}, ${attributes}, 1, '${prefix}-order-' || ${PADDED}, ?, ? FROM n`,
      )
      .bind(count, connectionId, connectionId, now, now),
    database
      .prepare(
        `${SEQUENCE} INSERT INTO scim_subject (user_id, profile_source_id, revision, created_at, updated_at) SELECT '${prefix}-user-' || ${PADDED}, '${prefix}-scim-user-' || ${PADDED}, 1, ?, ? FROM n`,
      )
      .bind(count, now, now),
  ]);
  return Array.from({ length: count }, (_, index) => `${prefix}-scim-user-${String(index).padStart(5, '0')}`);
}

/** Seeds direct memberships of existing SCIM Users in a Group, as rows an earlier request committed. */
export async function seedMemberships(groupId: string, scimUserIds: readonly string[]): Promise<void> {
  await testDatabase()
    .prepare(
      "INSERT INTO scim_group_member (group_id, scim_user_id, connection_id, created_at) SELECT ?, value, (SELECT connection_id FROM scim_group WHERE id = ?), '2026-01-01T00:00:00.000Z' FROM json_each(?)",
    )
    .bind(groupId, groupId, JSON.stringify(scimUserIds))
    .run();
}

/** Seeds `count` Groups `<displayName> 0`, ... in a connection and provisioning domain, each with one direct member. */
export async function seedGroupsWithMember(
  count: number,
  prefix: string,
  displayName: string,
  scimUserId: string,
  connectionId = GROUP_CONNECTION_ID,
  provisioningDomainId = GROUP_CONNECTION_ID,
): Promise<void> {
  const database = testDatabase();
  const now = new Date().toISOString();
  await database.batch([
    database
      .prepare(
        `${SEQUENCE} INSERT INTO scim_group (id, connection_id, provisioning_domain_id, display_name, display_name_key, external_id, revision, order_key, created_at, updated_at) SELECT '${prefix}-group-' || ${PADDED}, ?, ?, ? || ' ' || i, lower(? || ' ' || i), NULL, 0, '${prefix}-group-order-' || ${PADDED}, ?, ? FROM n`,
      )
      .bind(count, connectionId, provisioningDomainId, displayName, displayName, now, now),
    database
      .prepare(
        `${SEQUENCE} INSERT INTO scim_group_member (group_id, scim_user_id, connection_id, created_at) SELECT '${prefix}-group-' || ${PADDED}, ?, ?, ? FROM n`,
      )
      .bind(count, scimUserId, connectionId, now),
  ]);
}
