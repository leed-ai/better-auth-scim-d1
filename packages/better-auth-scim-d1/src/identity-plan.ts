// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/identity.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { AuthContext } from 'better-auth';

import { planBetterAuthSessionDeletion } from './better-auth-tables.ts';
import type { SCIMOptions } from './configuration.ts';
import { createSCIMReconcileContext, planHookStatements } from './hook-context.ts';
import { selectReconciledProfile } from './hook-profile.ts';
import type { SCIMIdentityState } from './hook-types.ts';
import type { IdentityGraph } from './identity-graph.ts';
import { planProjectionReconciliation } from './projection-plan.ts';
import type { RequestPlan } from './request-plan.ts';
import { planProfileSource, planSubjectLock } from './subject-plan.ts';

/**
 * Recomputes one Better Auth user's global lifecycle state from every SCIM User linked to it (the
 * graph already holds the request's changes) and records its consequences: a profile source that no
 * longer takes part is cleared, `identity.reconcileUser` contributes its statements, and a user with
 * no active source loses every session.
 */
export async function planIdentityReconciliation(
  options: SCIMOptions,
  auth: AuthContext,
  plan: RequestPlan,
  graph: IdentityGraph,
  userId: string,
): Promise<SCIMIdentityState> {
  const subject = planSubjectLock(plan, graph, userId);
  const sources = graph.participatingSources(userId);
  if (subject.profileSourceId && !sources.some((source) => source.id === subject.profileSourceId)) {
    planProfileSource(plan, subject, null);
  }
  const active = sources.some((source) => source.active);
  const state: SCIMIdentityState = {
    userId,
    active,
    ...selectReconciledProfile(graph, userId, sources),
    ...(subject.profileSourceId ? { profileSourceId: subject.profileSourceId } : {}),
    sources: sources.map((source) => ({
      id: source.id,
      connectionId: source.connectionId,
      provisioningDomainId: source.provisioningDomainId,
      active: source.active,
    })),
  };
  const identity = options.identity;
  if (identity?.reconcileUser) {
    await planHookStatements(
      plan,
      () =>
        identity.reconcileUser?.(
          { ...state, sources: state.sources.map((source) => ({ ...source })) },
          createSCIMReconcileContext(plan),
        ),
      'SCIM identity reconciliation failed',
    );
  }
  if (!active) {
    planBetterAuthSessionDeletion(plan, auth, userId);
    if (auth.secondaryStorage) {
      plan.afterCommit(async () => {
        await auth.internalAdapter.deleteUserSessions(userId);
      });
    }
  }
  return state;
}

/**
 * Records the reconciliation of everything a request changed for one Better Auth user: its
 * projection in each provisioning domain the request touched, then, for changes to its SCIM Users
 * themselves, its global identity state.
 */
export async function planUserReconciliation(
  options: SCIMOptions,
  auth: AuthContext,
  plan: RequestPlan,
  graph: IdentityGraph,
  input: { userId: string; provisioningDomainIds: readonly string[]; identity: boolean },
): Promise<void> {
  planSubjectLock(plan, graph, input.userId);
  for (const provisioningDomainId of new Set(input.provisioningDomainIds)) {
    await planProjectionReconciliation(options, plan, graph, { provisioningDomainId, userId: input.userId });
  }
  if (input.identity) await planIdentityReconciliation(options, auth, plan, graph, input.userId);
}
