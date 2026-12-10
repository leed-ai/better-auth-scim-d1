// SPDX-License-Identifier: MIT
import type { SCIMConnection } from './configuration.ts';
import type { RequestPlan, SCIMD1Store } from './request-plan.ts';
import { createSCIMError } from './scim-error.ts';
import { type SCIMUser, type SCIMUserRow, toSCIMUser } from './scim-user-record.ts';
import { quoteIdentifier as q } from './tables.ts';

function domainChanged(): never {
  throw createSCIMError('CONFLICT', {
    detail: 'The connection provisioningDomainId changed after resources were created',
  });
}

async function findOne(store: SCIMD1Store, where: string, ...params: unknown[]): Promise<SCIMUser | null> {
  const row = await store.database
    .prepare(`SELECT * FROM ${q(store.tables.user)} WHERE ${where}`)
    .bind(...params)
    .first<SCIMUserRow>();
  return row ? toSCIMUser(row) : null;
}

/** Reads a connection's SCIM User by resource id. */
export async function findSCIMUser(
  store: SCIMD1Store,
  connection: SCIMConnection,
  scimUserId: string,
): Promise<SCIMUser | null> {
  const user = await findOne(store, 'id = ? AND connection_id = ?', scimUserId, connection.id);
  if (user && user.provisioningDomainId !== connection.provisioningDomainId) domainChanged();
  return user;
}

/** Reads a connection's SCIM User by its exact externalId. */
export async function findSCIMUserByExternalId(
  store: SCIMD1Store,
  connection: SCIMConnection,
  externalId: string,
): Promise<SCIMUser | null> {
  const user = await findOne(store, 'connection_id = ? AND external_id = ?', connection.id, externalId);
  if (user && user.provisioningDomainId !== connection.provisioningDomainId) domainChanged();
  return user;
}

/** Fails when any of the connection's SCIM Users belongs to another provisioning domain. */
export async function assertUserConnectionDomainStable(
  store: SCIMD1Store,
  connection: SCIMConnection,
): Promise<void> {
  const mismatched = await store.database
    .prepare(
      `SELECT 1 FROM ${q(store.tables.user)} WHERE connection_id = ? AND provisioning_domain_id <> ? LIMIT 1`,
    )
    .bind(connection.id, connection.provisioningDomainId)
    .first();
  if (mismatched) domainChanged();
}

/** The uniqueness keys a SCIM User claims within its connection. */
export interface SCIMUserKeys {
  readonly userNameKey: string;
  readonly externalId: string | undefined;
}

/**
 * Fails with RFC 7644 `uniqueness` when another SCIM User of the connection already holds this
 * userName or externalId.
 */
export async function assertSCIMUserKeysAvailable(
  store: SCIMD1Store,
  connection: SCIMConnection,
  keys: SCIMUserKeys,
  excludeSCIMUserId?: string,
): Promise<void> {
  const table = q(store.tables.user);
  const [byUserName, byExternalId] = await store.database.batch<{ id: string }>([
    store.database
      .prepare(`SELECT id FROM ${table} WHERE connection_id = ? AND user_name_key = ?`)
      .bind(connection.id, keys.userNameKey),
    store.database
      .prepare(`SELECT id FROM ${table} WHERE connection_id = ? AND external_id = ?`)
      .bind(connection.id, keys.externalId ?? null),
  ]);
  const taken = (result: D1Result<{ id: string }> | undefined) =>
    (result?.results ?? []).some(({ id }) => id !== excludeSCIMUserId);
  if (taken(byUserName)) {
    throw createSCIMError('CONFLICT', {
      detail: 'SCIM User userName already exists',
      scimType: 'uniqueness',
    });
  }
  if (keys.externalId !== undefined && taken(byExternalId)) {
    throw createSCIMError('CONFLICT', {
      detail: 'SCIM User externalId already exists',
      scimType: 'uniqueness',
    });
  }
}

/** Fails with `uniqueness` when the connection already provisions this Better Auth user. */
export async function assertConnectionUserAvailable(
  store: SCIMD1Store,
  connection: SCIMConnection,
  userId: string,
): Promise<void> {
  if (await findOne(store, 'connection_id = ? AND user_id = ?', connection.id, userId)) {
    throw createSCIMError('CONFLICT', {
      detail: 'This connection already provisions the resolved Better Auth User',
      scimType: 'uniqueness',
    });
  }
}

/** The SCIM User row values a create or update writes. */
export interface SCIMUserValues {
  readonly userName: string;
  readonly externalId: string | undefined;
  readonly primaryEmail: string;
  readonly emailValues: string;
  readonly workEmailValues: string;
  readonly displayName: string;
  readonly serializedAttributes: string;
  readonly active: boolean;
}

/** Records the insert of a SCIM User. */
export function planSCIMUserInsert(plan: RequestPlan, user: SCIMUser): void {
  plan.add(
    plan.prepare(
      `INSERT INTO ${q(plan.store.tables.user)} (id, connection_id, provisioning_domain_id, user_id, user_name, user_name_key, external_id, primary_email, email_values, work_email_values, display_name, display_name_key, attributes, active, order_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      user.id,
      user.connectionId,
      user.provisioningDomainId,
      user.userId,
      user.userName,
      user.userNameKey,
      user.externalId,
      user.primaryEmail,
      user.emailValues,
      user.workEmailValues,
      user.displayName,
      user.displayNameKey,
      user.serializedAttributes,
      user.active ? 1 : 0,
      user.orderKey,
      user.createdAt.toISOString(),
      user.updatedAt.toISOString(),
    ),
  );
}

/** Records the update of a SCIM User's writable state. */
export function planSCIMUserUpdate(plan: RequestPlan, user: SCIMUser): void {
  plan.add(
    plan.prepare(
      `UPDATE ${q(plan.store.tables.user)} SET user_name = ?, user_name_key = ?, external_id = ?, primary_email = ?, email_values = ?, work_email_values = ?, display_name = ?, display_name_key = ?, attributes = ?, active = ?, updated_at = ? WHERE id = ?`,
      user.userName,
      user.userNameKey,
      user.externalId,
      user.primaryEmail,
      user.emailValues,
      user.workEmailValues,
      user.displayName,
      user.displayNameKey,
      user.serializedAttributes,
      user.active ? 1 : 0,
      user.updatedAt.toISOString(),
      user.id,
    ),
  );
}

/** Records the deletion of a SCIM User with its memberships and grants. */
export function planSCIMUserDelete(plan: RequestPlan, user: SCIMUser): void {
  const { tables } = plan.store;
  plan.add(
    plan.prepare(`DELETE FROM ${q(tables.groupMember)} WHERE scim_user_id = ?`, user.id),
    plan.prepare(`DELETE FROM ${q(tables.projectionGrant)} WHERE scim_user_id = ?`, user.id),
    plan.prepare(`DELETE FROM ${q(tables.user)} WHERE id = ?`, user.id),
  );
}
