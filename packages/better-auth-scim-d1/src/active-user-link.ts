// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/identity.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { classifyBatchError, SCIMStaleReadError } from './request-plan.ts';
import { quoteIdentifier as q, resolveSCIMD1TableNames, type SCIMD1TableNames } from './tables.ts';

/** Exact external directory reference for one connection-owned SCIM User. */
export interface SCIMUserExternalIdReference {
  connectionId: string;
  externalId: string;
}

/** Database access for {@link acquireActiveSCIMUserLink}: the plugin's D1 database and its table names. */
export interface SCIMActiveUserLinkContext {
  database: D1Database;
  tables?: Partial<SCIMD1TableNames>;
}

/** An active provisioned User link, and the statements that hold it for the caller's batch. */
export interface SCIMActiveUserLink {
  scimUserId: string;
  userId: string;
  /**
   * Add these to the batch that relies on the link, before the statements that depend on it. They
   * assert the link is still active and unchanged, and claim the user's next subject revision, so a
   * concurrent lifecycle change either commits first and rolls this batch back, or waits for it.
   */
  statements: readonly D1PreparedStatement[];
}

interface LinkRow {
  id: string;
  user_id: string;
  revision: number;
}

/**
 * Finds the active SCIM User a connection provisions under this exact externalId, for an
 * application that acts on that link in its own D1 batch (for example, signing the user in through
 * the same directory). It never falls back to userName, email or deleted identities. Returns null
 * when there is no active link; when the batch that uses it fails because the link changed,
 * {@link isSCIMActiveUserLinkConflict} is true and the caller can start again from fresh state.
 */
export async function acquireActiveSCIMUserLink(
  reference: SCIMUserExternalIdReference,
  context: SCIMActiveUserLinkContext,
): Promise<SCIMActiveUserLink | null> {
  const tables = resolveSCIMD1TableNames(context.tables);
  const { database } = context;
  const linked = `SELECT u.id, u.user_id, s.revision FROM ${q(tables.user)} u JOIN ${q(tables.connection)} c ON c.id = u.connection_id AND c.status = 'active' AND c.provisioning_domain_id = u.provisioning_domain_id JOIN ${q(tables.subject)} s ON s.user_id = u.user_id WHERE u.connection_id = ? AND u.external_id = ? AND u.active = 1 AND NOT EXISTS (SELECT 1 FROM ${q(tables.identityTombstone)} t WHERE t.connection_id = u.connection_id AND t.external_id = u.external_id)`;
  const row = await database
    .prepare(linked)
    .bind(reference.connectionId, reference.externalId)
    .first<LinkRow>();
  if (!row) return null;
  const requestId = crypto.randomUUID();
  const guard = q(tables.requestGuard);
  return {
    scimUserId: row.id,
    userId: row.user_id,
    statements: [
      database
        .prepare(
          `INSERT INTO ${guard} (request_id, sequence, ok) VALUES (?, 0, CASE WHEN EXISTS (SELECT 1 FROM (${linked}) WHERE id = ? AND revision = ?) THEN 1 ELSE 0 END)`,
        )
        .bind(requestId, reference.connectionId, reference.externalId, row.id, row.revision),
      database
        .prepare(`UPDATE ${q(tables.subject)} SET revision = revision + 1, updated_at = ? WHERE user_id = ?`)
        .bind(new Date().toISOString(), row.user_id),
      database.prepare(`DELETE FROM ${guard} WHERE request_id = ?`).bind(requestId),
    ],
  };
}

/** Whether a batch failed because a link acquired with {@link acquireActiveSCIMUserLink} changed before it committed. */
export function isSCIMActiveUserLinkConflict(error: unknown, tables?: Partial<SCIMD1TableNames>): boolean {
  return classifyBatchError(error, resolveSCIMD1TableNames(tables)) instanceof SCIMStaleReadError;
}
