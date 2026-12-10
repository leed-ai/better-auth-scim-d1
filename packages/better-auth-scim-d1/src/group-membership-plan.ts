// SPDX-License-Identifier: MIT
import { planActiveConnectionFence } from './connection-binding.ts';
import { findMemberUserIds } from './group-store.ts';
import { IdentityGraph } from './identity-graph.ts';
import { planUserReconciliation } from './identity-plan.ts';
import { planPendingProjection, splitProjectionUsers } from './pending-projection.ts';
import { RequestPlan } from './request-plan.ts';
import type { SCIMRequestContext } from './scim-runtime.ts';
import { planSubjectLocks } from './subject-plan.ts';

/** Reads the Better Auth users behind these SCIM Users and their identity graph, with the Group in it. */
export async function loadMembershipGraph(
  context: SCIMRequestContext,
  scimUserIds: readonly string[],
  groupIds: readonly string[] = [],
): Promise<{ graph: IdentityGraph; owners: Map<string, string> }> {
  const owners = await findMemberUserIds(context.store, context.connection.id, scimUserIds);
  const graph = await IdentityGraph.load(context.store, [...new Set(owners.values())], groupIds);
  return { graph, owners };
}

/** Starts a Group write's plan: the connection fence. */
export function startGroupPlan(context: SCIMRequestContext): RequestPlan {
  const plan = new RequestPlan(context.store);
  planActiveConnectionFence(plan, context.connection);
  return plan;
}

/**
 * Records the reconciliation of every Better Auth user whose SCIM Users' Group memberships or Group
 * sources the request changed: their subjects are locked together, then each user's projection in
 * the connection's provisioning domain is recomputed from the graph. Past `maxInlineProjectionUsers`,
 * the remaining users are recorded as pending projection work in the same batch instead.
 */
export async function planMembershipReconciliation(
  context: SCIMRequestContext,
  plan: RequestPlan,
  graph: IdentityGraph,
  owners: ReadonlyMap<string, string>,
  affectedSCIMUserIds: Iterable<string>,
): Promise<void> {
  const userIds = [
    ...new Set(
      [...affectedSCIMUserIds].flatMap((id) => {
        const userId = owners.get(id);
        return userId ? [userId] : [];
      }),
    ),
  ].toSorted();
  planSubjectLocks(plan, graph, userIds);
  const { inline, deferred } = splitProjectionUsers(context.options, userIds);
  for (const userId of inline) {
    await planUserReconciliation(context.options, context.auth, plan, graph, {
      userId,
      provisioningDomainIds: [context.connection.provisioningDomainId],
      identity: false,
    });
  }
  planPendingProjection(context.options, plan, context.connection.provisioningDomainId, deferred);
}
