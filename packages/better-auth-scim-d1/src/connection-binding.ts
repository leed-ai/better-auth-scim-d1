// SPDX-License-Identifier: MIT
import type { SCIMConnection } from './configuration.ts';
import { prepareChunked } from './d1-limits.ts';
import type { RequestPlan, SCIMD1Store } from './request-plan.ts';
import { createSCIMError } from './scim-error.ts';
import { quoteIdentifier as q } from './tables.ts';

/** Lifecycle of a connection's binding: active, being decommissioned, or retired. */
export type SCIMConnectionBindingStatus = 'active' | 'reconciling' | 'complete';

/** A connection's immutable provisioning domain plus its decommission progress. */
export interface SCIMConnectionBinding {
  readonly id: string;
  readonly provisioningDomainId: string;
  readonly status: SCIMConnectionBindingStatus;
  readonly revision: number;
  readonly createdAt: string;
  readonly decommissionedAt: string | null;
  readonly decommissionCompletedAt: string | null;
  readonly decommissionCursorUserId: string | null;
  readonly decommissionReconciledUserCount: number;
  readonly decommissionBatchCount: number;
  readonly decommissionLeaseId: string | null;
  readonly decommissionLeaseExpiresAt: string | null;
}

interface BindingRow {
  id: string;
  provisioning_domain_id: string;
  status: SCIMConnectionBindingStatus;
  revision: number;
  created_at: string;
  decommissioned_at: string | null;
  decommission_completed_at: string | null;
  decommission_cursor_user_id: string | null;
  decommission_reconciled_user_count: number;
  decommission_batch_count: number;
  decommission_lease_id: string | null;
  decommission_lease_expires_at: string | null;
}

function toBinding(row: BindingRow): SCIMConnectionBinding {
  return {
    id: row.id,
    provisioningDomainId: row.provisioning_domain_id,
    status: row.status,
    revision: row.revision,
    createdAt: row.created_at,
    decommissionedAt: row.decommissioned_at,
    decommissionCompletedAt: row.decommission_completed_at,
    decommissionCursorUserId: row.decommission_cursor_user_id,
    decommissionReconciledUserCount: row.decommission_reconciled_user_count,
    decommissionBatchCount: row.decommission_batch_count,
    decommissionLeaseId: row.decommission_lease_id,
    decommissionLeaseExpiresAt: row.decommission_lease_expires_at,
  };
}

/** Reads a connection's binding, or null when the connection has never written anything. */
export async function findSCIMConnectionBinding(
  store: SCIMD1Store,
  connectionId: string,
): Promise<SCIMConnectionBinding | null> {
  const row = await store.database
    .prepare(`SELECT * FROM ${q(store.tables.connection)} WHERE id = ?`)
    .bind(connectionId)
    .first<BindingRow>();
  return row ? toBinding(row) : null;
}

/** Reads the connections among these ids that no longer take part in lifecycle or access state. */
export async function findDecommissionedSCIMConnectionIds(
  store: SCIMD1Store,
  connectionIds: readonly string[],
): Promise<Set<string>> {
  if (connectionIds.length === 0) return new Set();
  const pages = await store.database.batch<{ id: string }>(
    prepareChunked(
      store.database,
      `SELECT id FROM ${q(store.tables.connection)} WHERE id IN (SELECT value FROM json_each(?)) AND status <> 'active'`,
      [...new Set(connectionIds)],
      (chunk) => [chunk],
    ),
  );
  return new Set(pages.flatMap(({ results }) => results.map(({ id }) => id)));
}

/**
 * Records, in a writing request's batch, the connection's binding (created on its first write) and
 * the assertion that it is still bound to this provisioning domain and active. A decommission that
 * starts while the request is deciding makes the batch roll back.
 */
export function planActiveConnectionFence(plan: RequestPlan, connection: SCIMConnection): void {
  const table = q(plan.store.tables.connection);
  plan.add(
    plan.prepare(
      `INSERT INTO ${table} (id, provisioning_domain_id, status, created_at) VALUES (?, ?, 'active', ?) ON CONFLICT (id) DO NOTHING`,
      connection.id,
      connection.provisioningDomainId,
      plan.timestamp,
    ),
  );
  plan.expect(
    `EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND provisioning_domain_id = ? AND status = 'active')`,
    connection.id,
    connection.provisioningDomainId,
  );
}

/**
 * The read half of the fence: fails a writing request whose connection was decommissioned (401) or
 * re-bound to another provisioning domain (409) since it authenticated.
 */
export async function assertSCIMConnectionWritable(
  store: SCIMD1Store,
  connection: SCIMConnection,
): Promise<void> {
  const binding = await findSCIMConnectionBinding(store, connection.id);
  if (!binding) return;
  if (binding.provisioningDomainId !== connection.provisioningDomainId) {
    throw createSCIMError('CONFLICT', {
      detail: 'The connection provisioningDomainId changed after the connection was first used',
    });
  }
  if (binding.status !== 'active') {
    throw createSCIMError('UNAUTHORIZED', { detail: 'SCIM connection is decommissioned' });
  }
}
