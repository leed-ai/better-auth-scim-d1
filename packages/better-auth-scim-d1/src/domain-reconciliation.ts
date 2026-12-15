// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/projection.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { AuthContext } from 'better-auth';

import { IdentityGraph } from './identity-graph.ts';
import { planIdentityReconciliation } from './identity-plan.ts';
import { planProjectionReconciliation } from './projection-plan.ts';
import type { RequestPlan, SCIMD1Store } from './request-plan.ts';
import type { SCIMRuntime } from './scim-runtime.ts';
import { planSubjectLocks } from './subject-plan.ts';
import { quoteIdentifier as q } from './tables.ts';

/** How many Better Auth users one page, and so one batch, reconciles. */
export const SCIM_RECONCILIATION_PAGE_SIZE = 50;

/** One page of a provisioning domain's Better Auth users, in user id order. */
export interface SCIMDomainPage {
  readonly userIds: readonly string[];
  readonly cursorUserId: string;
  readonly hasMore: boolean;
}

/** Reads the next page of Better Auth users with a SCIM User in the domain, after the cursor. */
export async function findSCIMDomainPage(
  store: SCIMD1Store,
  provisioningDomainId: string,
  cursorUserId: string | null,
): Promise<SCIMDomainPage | null> {
  const { results } = await store.database
    .prepare(
      `SELECT DISTINCT user_id FROM ${q(store.tables.user)} WHERE provisioning_domain_id = ? AND (? IS NULL OR user_id > ?) ORDER BY user_id LIMIT ?`,
    )
    .bind(provisioningDomainId, cursorUserId, cursorUserId, SCIM_RECONCILIATION_PAGE_SIZE + 1)
    .all<{ user_id: string }>();
  const userIds = results.slice(0, SCIM_RECONCILIATION_PAGE_SIZE).map((row) => row.user_id);
  const cursor = userIds.at(-1);
  if (!cursor) return null;
  return { userIds, cursorUserId: cursor, hasMore: results.length > SCIM_RECONCILIATION_PAGE_SIZE };
}

/**
 * Records, in one plan, the reconciliation of a page of the domain's users: their subjects are
 * locked together, then each user's projection in the domain and, when `identity` is set, global
 * identity state are recomputed from a fresh graph. A decommission names the connection it retires,
 * so users whose last active source was there count as deactivated by this request.
 */
export async function planDomainPageReconciliation(
  runtime: SCIMRuntime,
  auth: AuthContext,
  plan: RequestPlan,
  input: {
    provisioningDomainId: string;
    page: SCIMDomainPage;
    identity: boolean;
    /** The connection being decommissioned: its SCIM Users took part until this request. */
    retiringConnectionId?: string;
  },
): Promise<void> {
  const graph = await IdentityGraph.load(runtime.store, input.page.userIds);
  if (input.retiringConnectionId) graph.retireConnection(input.retiringConnectionId);
  planSubjectLocks(plan, graph, input.page.userIds);
  for (const userId of input.page.userIds) {
    await planProjectionReconciliation(runtime.options, plan, graph, {
      provisioningDomainId: input.provisioningDomainId,
      userId,
    });
  }
  if (!input.identity) return;
  for (const userId of input.page.userIds) {
    await planIdentityReconciliation(runtime.options, auth, plan, graph, userId);
  }
}
