// SPDX-License-Identifier: MIT
import type { AuthContext } from 'better-auth';

import { planBetterAuthSessionDeletion } from './better-auth-tables.ts';
import type { SCIMOptions } from './configuration.ts';
import type { SCIMIdentityState } from './hook-types.ts';
import type { RequestPlan } from './request-plan.ts';

/** The Better Auth users whose sessions a reconcile hook asked to keep, per request. */
const kept = new WeakMap<RequestPlan, Set<string>>();

/** Records that a hook refused this request's deactivation of the user: its sessions are kept. */
export function keepSCIMSessions(plan: RequestPlan, userId: string): void {
  const users = kept.get(plan) ?? new Set<string>();
  users.add(userId);
  kept.set(plan, users);
}

/**
 * Records the deletion of every session of a user this request deactivates, from the database in the
 * batch and from secondary storage after it commits. Nothing is deleted when the request did not move
 * the user from active to inactive, when `identity.revokeSessions` is `false`, or when a reconcile
 * hook called `keepSessions()` for the user in this request.
 */
export function planSCIMSessionRevocation(
  options: SCIMOptions,
  auth: AuthContext,
  plan: RequestPlan,
  state: SCIMIdentityState,
): void {
  if (!state.deactivated || options.identity?.revokeSessions === false) return;
  if (kept.get(plan)?.has(state.userId)) return;
  const { userId } = state;
  planBetterAuthSessionDeletion(plan, auth, userId);
  if (auth.secondaryStorage) {
    plan.afterCommit(async () => {
      await auth.internalAdapter.deleteUserSessions(userId);
    });
  }
}
