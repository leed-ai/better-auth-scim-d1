// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/managed-connections.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { APIError } from 'better-auth/api';

import type { SCIMScope } from './configuration.ts';
import { type ManagedTokenDigest, parseManagedScopes } from './managed-credentials.ts';
import type { RequestPlan, SCIMD1Store } from './request-plan.ts';
import { quoteIdentifier as q } from './tables.ts';

/** Error code returned when a managed connection creation request ID is reused. */
export const SCIM_MANAGED_CREATION_REQUEST_ID_CONFLICT = 'SCIM_MANAGED_CREATION_REQUEST_ID_CONFLICT';

/** Lifecycle state for a framework-managed SCIM connection. */
export type SCIMManagedConnectionStatus = 'active' | 'decommissioning' | 'decommissioned';

/** Lifecycle state for a framework-managed SCIM credential. */
export type SCIMManagedCredentialStatus = 'active' | 'expired' | 'revoked' | 'decommissioned';

export type SCIMManagedConnectionEventType =
  | 'connection.created'
  | 'credential.issued'
  | 'credential.rotated'
  | 'credential.revoked'
  | 'connection.decommissioning'
  | 'connection.decommissioned';

/** A managed connection row as stored. */
export interface ManagedConnectionRow {
  id: string;
  creation_request_id: string;
  provisioning_domain_id: string;
  status: SCIMManagedConnectionStatus;
  revision: number;
  created_at: string;
  created_by: string;
  decommission_started_at: string | null;
  decommission_started_by: string | null;
  decommissioned_at: string | null;
  decommissioned_by: string | null;
}

/** A managed credential row as stored. */
export interface ManagedCredentialRow {
  id: string;
  connection_id: string;
  active_slot_key: string;
  status: SCIMManagedCredentialStatus;
  scopes: string;
  expires_at: string;
  created_at: string;
  created_by: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
}

/** Public state for one framework-managed SCIM connection. */
export interface SCIMManagedConnection {
  /**
   * Immutable application-supplied correlation for the logical creation operation. It identifies
   * ownership during recovery; it does not replay a credential or make creation idempotent.
   */
  creationRequestId: string;
  connectionId: string;
  provisioningDomainId: string;
  status: SCIMManagedConnectionStatus;
  createdAt: Date;
  createdBy: string;
  decommissionStartedAt: Date | null;
  decommissionStartedBy: string | null;
  decommissionedAt: Date | null;
  decommissionedBy: string | null;
}

/** Public state for one framework-managed SCIM credential. */
export interface SCIMManagedCredential {
  credentialId: string;
  status: SCIMManagedCredentialStatus;
  scopes: readonly SCIMScope[];
  expiresAt: Date;
  createdAt: Date;
  createdBy: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  revokedBy: string | null;
}

/** One bounded audit event emitted by the managed SCIM catalog. */
export interface SCIMManagedConnectionEvent {
  sequence: number;
  type: SCIMManagedConnectionEventType;
  actorId: string;
  credentialId: string | null;
  createdAt: Date;
}

const toDate = (value: string | null): Date | null => (value === null ? null : new Date(value));

export function toManagedConnection(row: ManagedConnectionRow): SCIMManagedConnection {
  return {
    creationRequestId: row.creation_request_id,
    connectionId: row.id,
    provisioningDomainId: row.provisioning_domain_id,
    status: row.status,
    createdAt: new Date(row.created_at),
    createdBy: row.created_by,
    decommissionStartedAt: toDate(row.decommission_started_at),
    decommissionStartedBy: row.decommission_started_by,
    decommissionedAt: toDate(row.decommissioned_at),
    decommissionedBy: row.decommissioned_by,
  };
}

export function toManagedCredential(
  row: ManagedCredentialRow,
  observedAt = new Date(),
): SCIMManagedCredential {
  const expiresAt = new Date(row.expires_at);
  return {
    credentialId: row.id,
    status: row.status === 'active' && expiresAt.getTime() <= observedAt.getTime() ? 'expired' : row.status,
    scopes: parseManagedScopes(row.scopes),
    expiresAt,
    createdAt: new Date(row.created_at),
    createdBy: row.created_by,
    lastUsedAt: toDate(row.last_used_at),
    revokedAt: toDate(row.revoked_at),
    revokedBy: row.revoked_by,
  };
}

export function createManagedNotFoundError(): APIError {
  return new APIError('NOT_FOUND', { message: 'Managed SCIM connection not found' });
}

export function createManagedConflictError(message: string): APIError {
  return new APIError('CONFLICT', { message });
}

export function createManagedCreationRequestConflictError(): APIError {
  return new APIError('CONFLICT', {
    code: SCIM_MANAGED_CREATION_REQUEST_ID_CONFLICT,
    message: 'Managed SCIM connection creation request ID already exists',
  });
}

export async function findManagedConnectionByCreationRequestId(
  store: SCIMD1Store,
  creationRequestId: string,
): Promise<ManagedConnectionRow | null> {
  return await store.database
    .prepare(`SELECT * FROM ${q(store.tables.managedConnection)} WHERE creation_request_id = ?`)
    .bind(creationRequestId)
    .first<ManagedConnectionRow>();
}

/** Reads a managed connection, scoped to the provisioning domain that owns it. */
export async function findManagedConnection(
  store: SCIMD1Store,
  connectionId: string,
  provisioningDomainId: string,
): Promise<ManagedConnectionRow | null> {
  return await store.database
    .prepare(`SELECT * FROM ${q(store.tables.managedConnection)} WHERE id = ? AND provisioning_domain_id = ?`)
    .bind(connectionId, provisioningDomainId)
    .first<ManagedConnectionRow>();
}

export async function listManagedCredentials(
  store: SCIMD1Store,
  connectionId: string,
  where = '',
): Promise<ManagedCredentialRow[]> {
  const { results } = await store.database
    .prepare(
      `SELECT * FROM ${q(store.tables.managedCredential)} WHERE connection_id = ? ${where} ORDER BY created_at DESC, id DESC`,
    )
    .bind(connectionId)
    .all<ManagedCredentialRow>();
  return results;
}

export async function getManagedConnectionState(store: SCIMD1Store, connection: ManagedConnectionRow) {
  const credentials = await listManagedCredentials(store, connection.id);
  return {
    connection: toManagedConnection(connection),
    credentials: credentials.map((credential) => toManagedCredential(credential)),
  };
}

/**
 * Records, in the plan, the assertion that the connection is unchanged since it was read (same
 * revision, same status) and the increment that claims the next revision, which numbers the event
 * the change records.
 */
export function planManagedConnectionRevision(
  plan: RequestPlan,
  connection: ManagedConnectionRow,
  set: Readonly<Record<string, string | null>> = {},
): number {
  const table = q(plan.store.tables.managedConnection);
  plan.expect(
    `EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND revision = ? AND status = ?)`,
    connection.id,
    connection.revision,
    connection.status,
  );
  const columns = Object.keys(set);
  plan.add(
    plan.prepare(
      `UPDATE ${table} SET revision = revision + 1${columns.map((column) => `, ${q(column)} = ?`).join('')} WHERE id = ?`,
      ...Object.values(set),
      connection.id,
    ),
  );
  return connection.revision + 1;
}

export function planManagedConnectionEvent(
  plan: RequestPlan,
  event: {
    connectionId: string;
    sequence: number;
    type: SCIMManagedConnectionEventType;
    actorId: string;
    credentialId?: string;
  },
): void {
  plan.add(
    plan.prepare(
      `INSERT INTO ${q(plan.store.tables.managedConnectionEvent)} (connection_id, sequence, type, actor_id, credential_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      event.connectionId,
      event.sequence,
      event.type,
      event.actorId,
      event.credentialId ?? null,
      plan.timestamp,
    ),
  );
}

export function activeSlotKey(connectionId: string, slotIndex: number): string {
  return `${connectionId}:active:${slotIndex}`;
}

export function inactiveSlotKey(credentialId: string): string {
  return `${credentialId}:inactive`;
}

/** Records the insert of a new active credential in the given slot. */
export function planCredentialInsert(
  plan: RequestPlan,
  input: {
    connectionId: string;
    credentialId: string;
    digest: ManagedTokenDigest;
    slotIndex: number;
    scopes: readonly string[];
    expiresAt: Date;
    actorId: string;
  },
): void {
  plan.add(
    plan.prepare(
      `INSERT INTO ${q(plan.store.tables.managedCredential)} (id, connection_id, token_digest, hash_version, active_slot_key, status, scopes, expires_at, created_at, created_by) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      input.credentialId,
      input.connectionId,
      input.digest.tokenDigest,
      input.digest.hashVersion,
      activeSlotKey(input.connectionId, input.slotIndex),
      JSON.stringify(input.scopes),
      input.expiresAt.toISOString(),
      plan.timestamp,
      input.actorId,
    ),
  );
}
