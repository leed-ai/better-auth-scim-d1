// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/group-provisioning.ts and group-state.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMConnection } from './configuration.ts';
import { prepareChunked } from './d1-limits.ts';
import type { RequestPlan, SCIMD1Store } from './request-plan.ts';
import { createSCIMError } from './scim-error.ts';
import { type SCIMGroup, type SCIMGroupRow, toSCIMGroup } from './scim-group-record.ts';
import { quoteIdentifier as q } from './tables.ts';

function domainChanged(): never {
  throw createSCIMError('CONFLICT', {
    detail: 'The connection provisioningDomainId changed after resources were created',
  });
}

export function groupNotFound(): never {
  throw createSCIMError('NOT_FOUND', { detail: 'SCIM Group not found' });
}

/** Reads a connection's SCIM Group by resource id. */
export async function findSCIMGroup(
  store: SCIMD1Store,
  connection: SCIMConnection,
  groupId: string,
): Promise<SCIMGroup | null> {
  const row = await store.database
    .prepare(`SELECT * FROM ${q(store.tables.group)} WHERE id = ? AND connection_id = ?`)
    .bind(groupId, connection.id)
    .first<SCIMGroupRow>();
  if (row && row.provisioning_domain_id !== connection.provisioningDomainId) domainChanged();
  return row ? toSCIMGroup(row) : null;
}

/** Fails when any of the connection's Groups belongs to another provisioning domain. */
export async function assertGroupConnectionDomainStable(
  store: SCIMD1Store,
  connection: SCIMConnection,
): Promise<void> {
  const mismatched = await store.database
    .prepare(
      `SELECT 1 FROM ${q(store.tables.group)} WHERE connection_id = ? AND provisioning_domain_id <> ? LIMIT 1`,
    )
    .bind(connection.id, connection.provisioningDomainId)
    .first();
  if (mismatched) domainChanged();
}

/** Fails with `uniqueness` when another Group of the connection holds this displayName or externalId. */
export async function assertGroupKeysAvailable(
  store: SCIMD1Store,
  connection: SCIMConnection,
  keys: { readonly displayNameKey: string; readonly externalId: string | undefined },
  excludeGroupId?: string,
): Promise<void> {
  const table = q(store.tables.group);
  const [byDisplayName, byExternalId] = await store.database.batch<{ id: string }>([
    store.database
      .prepare(`SELECT id FROM ${table} WHERE connection_id = ? AND display_name_key = ?`)
      .bind(connection.id, keys.displayNameKey),
    store.database
      .prepare(`SELECT id FROM ${table} WHERE connection_id = ? AND external_id = ?`)
      .bind(connection.id, keys.externalId ?? null),
  ]);
  const taken = (result: D1Result<{ id: string }> | undefined) =>
    (result?.results ?? []).some(({ id }) => id !== excludeGroupId);
  if (taken(byDisplayName)) {
    throw createSCIMError('CONFLICT', {
      detail: 'SCIM Group displayName already exists',
      scimType: 'uniqueness',
    });
  }
  if (keys.externalId !== undefined && taken(byExternalId)) {
    throw createSCIMError('CONFLICT', {
      detail: 'SCIM Group externalId already exists',
      scimType: 'uniqueness',
    });
  }
}

/** The Better Auth user of each SCIM User of the connection among these ids. */
export async function findMemberUserIds(
  store: SCIMD1Store,
  connectionId: string,
  scimUserIds: readonly string[],
): Promise<Map<string, string>> {
  if (scimUserIds.length === 0) return new Map();
  const results = await store.database.batch<{ id: string; user_id: string }>(
    prepareChunked(
      store.database,
      `SELECT id, user_id FROM ${q(store.tables.user)} WHERE connection_id = ? AND id IN (SELECT value FROM json_each(?))`,
      [...new Set(scimUserIds)],
      (chunk) => [connectionId, chunk],
    ),
  );
  return new Map(results.flatMap(({ results: rows }) => rows.map((row) => [row.id, row.user_id] as const)));
}

/** Fails with `invalidValue` unless every id names a SCIM User of the connection. */
export function assertConnectionOwnsUsers(
  owners: ReadonlyMap<string, string>,
  scimUserIds: readonly string[],
): void {
  if (scimUserIds.every((id) => owners.has(id))) return;
  throw createSCIMError('BAD_REQUEST', {
    detail: 'One or more Group members are invalid',
    scimType: 'invalidValue',
  });
}

/** A Group and its direct members, read as one snapshot; null when the connection has no such Group. */
export async function findSCIMGroupWithMembers(
  store: SCIMD1Store,
  connection: SCIMConnection,
  groupId: string,
): Promise<{ group: SCIMGroup; memberIds: string[] } | null> {
  const [groups, members] = await store.database.batch<Record<string, unknown>>([
    store.database
      .prepare(`SELECT * FROM ${q(store.tables.group)} WHERE id = ? AND connection_id = ?`)
      .bind(groupId, connection.id),
    store.database
      .prepare(
        `SELECT scim_user_id FROM ${q(store.tables.groupMember)} WHERE group_id = ? ORDER BY created_at, scim_user_id`,
      )
      .bind(groupId),
  ]);
  // The first result holds rows of the Group table, selected whole above.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const row = groups?.results[0] as SCIMGroupRow | undefined;
  if (!row) return null;
  if (row.provisioning_domain_id !== connection.provisioningDomainId) domainChanged();
  return {
    group: toSCIMGroup(row),
    memberIds: (members?.results ?? []).map((member) => String(member['scim_user_id'])),
  };
}

/** The direct members of a Group, in the order they joined. */
export async function findGroupMemberIds(store: SCIMD1Store, groupId: string): Promise<string[]> {
  const { results } = await store.database
    .prepare(
      `SELECT scim_user_id FROM ${q(store.tables.groupMember)} WHERE group_id = ? ORDER BY created_at, scim_user_id`,
    )
    .bind(groupId)
    .all<{ scim_user_id: string }>();
  return results.map((row) => row.scim_user_id);
}

/**
 * Records the assertion that the Group is at the revision the request read and the write that
 * claims the next one, with the Group's new state. Every change to a Group or its memberships does
 * this, so concurrent changes to one Group serialize.
 */
export function planGroupLock(plan: RequestPlan, group: SCIMGroup): void {
  const table = q(plan.store.tables.group);
  plan.expect(`(SELECT revision FROM ${table} WHERE id = ?) = ?`, group.id, group.revision);
  plan.add(
    plan.prepare(
      `UPDATE ${table} SET revision = revision + 1, updated_at = ? WHERE id = ?`,
      plan.timestamp,
      group.id,
    ),
  );
}

/** Records the insert of a new Group. */
export function planGroupInsert(plan: RequestPlan, group: SCIMGroup): void {
  plan.add(
    plan.prepare(
      `INSERT INTO ${q(plan.store.tables.group)} (id, connection_id, provisioning_domain_id, display_name, display_name_key, external_id, revision, order_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      group.id,
      group.connectionId,
      group.provisioningDomainId,
      group.displayName,
      group.displayNameKey,
      group.externalId,
      group.orderKey,
      group.createdAt.toISOString(),
      group.updatedAt.toISOString(),
    ),
  );
}

/** Records a Group's new displayName and externalId. */
export function planGroupMetadataUpdate(plan: RequestPlan, group: SCIMGroup): void {
  plan.add(
    plan.prepare(
      `UPDATE ${q(plan.store.tables.group)} SET display_name = ?, display_name_key = ?, external_id = ? WHERE id = ?`,
      group.displayName,
      group.displayNameKey,
      group.externalId,
      group.id,
    ),
  );
}

/** Records membership changes as set-based statements: one delete and one insert per chunk of ids. */
export function planMembershipChanges(
  plan: RequestPlan,
  group: Pick<SCIMGroup, 'id' | 'connectionId'>,
  added: readonly string[],
  removed: readonly string[],
): void {
  const table = q(plan.store.tables.groupMember);
  const { database } = plan.store;
  plan.add(
    ...prepareChunked(
      database,
      `DELETE FROM ${table} WHERE group_id = ? AND scim_user_id IN (SELECT value FROM json_each(?))`,
      removed,
      (chunk) => [group.id, chunk],
    ),
    ...prepareChunked(
      database,
      `INSERT INTO ${table} (group_id, scim_user_id, connection_id, created_at) SELECT ?, value, ?, ? FROM json_each(?)`,
      added,
      (chunk) => [group.id, group.connectionId, plan.timestamp, chunk],
    ),
  );
}
