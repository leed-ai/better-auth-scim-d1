// SPDX-License-Identifier: MIT
import { generateId } from '@better-auth/core/utils/id';

import type { SCIMOptions } from './configuration.ts';
import { prepareChunked } from './d1-limits.ts';
import { IdentityGraph } from './identity-graph.ts';
import { planProjectionReconciliation } from './projection-plan.ts';
import { RequestPlan, type SCIMD1Store, type SCIMLogger } from './request-plan.ts';
import type { SCIMRuntime } from './scim-runtime.ts';
import { planSubjectLocks } from './subject-plan.ts';
import { quoteIdentifier as q } from './tables.ts';
import { runSCIMWrite } from './write-attempts.ts';

/** How many users a request projects inline, and a pending page holds, unless `maxInlineProjectionUsers` says otherwise. */
export const SCIM_DEFAULT_MAX_INLINE_PROJECTION_USERS = 50;

/** How long a claim on a page of pending projection work lasts before another caller may take it. */
export const SCIM_PROJECTION_LEASE_DURATION_MS = 5 * 60 * 1000;

/** The outcome of processing one page of a provisioning domain's pending projection work. */
export interface SCIMPendingProjectionResult {
  readonly provisioningDomainId: string;
  /** How many Better Auth users this call recomputed; 0 when there was nothing it could claim. */
  readonly processedUsers: number;
  /** Whether pending work is left for the domain, including pages other callers hold. */
  readonly hasMore: boolean;
}

/** The page size for pending projection work, and the most users a request projects inline. */
export function maxInlineProjectionUsers(options: SCIMOptions): number {
  return options.maxInlineProjectionUsers ?? SCIM_DEFAULT_MAX_INLINE_PROJECTION_USERS;
}

/**
 * Splits the users a request must reproject, in order, into those it projects in its own batch and
 * those it leaves pending. Without a projection there is nothing to defer.
 */
export function splitProjectionUsers(
  options: SCIMOptions,
  userIds: readonly string[],
): { inline: readonly string[]; deferred: readonly string[] } {
  const limit = maxInlineProjectionUsers(options);
  if (!options.projection || userIds.length <= limit) return { inline: userIds, deferred: [] };
  return { inline: userIds.slice(0, limit), deferred: userIds.slice(limit) };
}

/**
 * Records, in the request's batch, that these users' projection in the domain must be recomputed,
 * so the work survives the request whatever happens after it commits. A user already pending is
 * released from any claim, so the change is not lost to a page being processed concurrently. Once the
 * batch commits, `scheduleProjection` is told.
 */
export function planPendingProjection(
  options: SCIMOptions,
  plan: RequestPlan,
  provisioningDomainId: string,
  userIds: readonly string[],
): void {
  if (userIds.length === 0) return;
  plan.add(
    ...prepareChunked(
      plan.store.database,
      `INSERT INTO ${q(plan.store.tables.projectionPending)} (provisioning_domain_id, user_id, created_at) SELECT ?, value, ? FROM json_each(?) WHERE true ON CONFLICT (provisioning_domain_id, user_id) DO UPDATE SET lease_id = NULL, lease_expires_at = NULL`,
      userIds,
      (chunk) => [provisioningDomainId, plan.timestamp, chunk],
    ),
  );
  if (options.scheduleProjection) {
    plan.afterCommit(async () => await options.scheduleProjection?.({ provisioningDomainId }));
  }
}

/** Claims up to `limit` unclaimed or expired pending users of the domain for this lease, in user id order. */
async function claimPage(
  store: SCIMD1Store,
  provisioningDomainId: string,
  leaseId: string,
  limit: number,
): Promise<string[]> {
  const table = q(store.tables.projectionPending);
  const now = new Date();
  const { results } = await store.database
    .prepare(
      `UPDATE ${table} SET lease_id = ?, lease_expires_at = ? WHERE provisioning_domain_id = ? AND user_id IN (SELECT user_id FROM ${table} WHERE provisioning_domain_id = ? AND (lease_id IS NULL OR lease_expires_at <= ?) ORDER BY user_id LIMIT ?) RETURNING user_id`,
    )
    .bind(
      leaseId,
      new Date(now.getTime() + SCIM_PROJECTION_LEASE_DURATION_MS).toISOString(),
      provisioningDomainId,
      provisioningDomainId,
      now.toISOString(),
      limit,
    )
    .all<{ user_id: string }>();
  return results.map((row) => row.user_id).toSorted();
}

async function hasPendingProjection(
  store: SCIMD1Store,
  provisioningDomainId: string,
  claimableOnly = false,
): Promise<boolean> {
  const row = await store.database
    .prepare(
      `SELECT 1 AS pending FROM ${q(store.tables.projectionPending)} WHERE provisioning_domain_id = ?${claimableOnly ? ' AND (lease_id IS NULL OR lease_expires_at <= ?)' : ''} LIMIT 1`,
    )
    .bind(provisioningDomainId, ...(claimableOnly ? [new Date().toISOString()] : []))
    .first<{ pending: number }>();
  return row !== null;
}

/**
 * Claims one page of the domain's pending projection work under a lease, recomputes those users'
 * projection from fresh reads and clears their pending rows, in one batch. Safe to run concurrently:
 * callers claim disjoint pages, a change committed after the reads makes the batch decide again, and
 * a page whose batch fails is released for the next caller.
 */
export async function processPendingProjectionPage(
  runtime: SCIMRuntime,
  logger: SCIMLogger,
  provisioningDomainId: string,
): Promise<SCIMPendingProjectionResult> {
  const { store, options } = runtime;
  const leaseId = generateId(32);
  const userIds = await claimPage(store, provisioningDomainId, leaseId, maxInlineProjectionUsers(options));
  if (userIds.length === 0) {
    return {
      provisioningDomainId,
      processedUsers: 0,
      hasMore: await hasPendingProjection(store, provisioningDomainId),
    };
  }
  const table = q(store.tables.projectionPending);
  try {
    const plan = await runSCIMWrite(async () => {
      const graph = await IdentityGraph.load(store, userIds);
      const attempt = new RequestPlan(store);
      planSubjectLocks(attempt, graph, userIds);
      for (const userId of userIds) {
        await planProjectionReconciliation(options, attempt, graph, { provisioningDomainId, userId });
      }
      attempt.add(
        attempt.prepare(
          `DELETE FROM ${table} WHERE provisioning_domain_id = ? AND lease_id = ?`,
          provisioningDomainId,
          leaseId,
        ),
      );
      await attempt.commit();
      return attempt;
    });
    await plan.runAfterCommit(logger);
  } catch (error) {
    try {
      await store.database
        .prepare(`UPDATE ${table} SET lease_id = NULL, lease_expires_at = NULL WHERE lease_id = ?`)
        .bind(leaseId)
        .run();
    } catch {
      // An unreleased claim expires on its own; the page's own error is the one to report.
    }
    throw error;
  }
  return {
    provisioningDomainId,
    processedUsers: userIds.length,
    hasMore: await hasPendingProjection(store, provisioningDomainId),
  };
}

/**
 * Processes one page of the domain's pending projection work on behalf of a SCIM request, when the
 * application does not schedule that work itself. A failure is logged and never fails the request.
 */
export async function drainPendingProjection(
  runtime: SCIMRuntime,
  logger: SCIMLogger,
  provisioningDomainId: string,
): Promise<void> {
  if (!runtime.options.projection || runtime.options.scheduleProjection) return;
  try {
    if (!(await hasPendingProjection(runtime.store, provisioningDomainId, true))) return;
    await processPendingProjectionPage(runtime, logger, provisioningDomainId);
  } catch (error) {
    logger.error('SCIM pending projection failed', error);
  }
}
