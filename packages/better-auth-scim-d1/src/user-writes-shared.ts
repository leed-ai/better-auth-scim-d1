// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import {
  type BetterAuthUserRecord,
  findBetterAuthUser,
  planBetterAuthUserProfileUpdate,
} from './better-auth-tables.ts';
import { planActiveConnectionFence } from './connection-binding.ts';
import { IdentityGraph } from './identity-graph.ts';
import { planUserReconciliation } from './identity-plan.ts';
import { RequestPlan, SCIMStaleReadError } from './request-plan.ts';
import { createSCIMError } from './scim-error.ts';
import type { SCIMRequestContext } from './scim-runtime.ts';
import type { SCIMUser } from './scim-user-record.ts';
import { assertSCIMUserKeysAvailable, planSCIMUserUpdate } from './scim-user-store.ts';
import { planSubjectLock } from './subject-plan.ts';
import { quoteIdentifier as q } from './tables.ts';
import { applySCIMUserState, type SCIMUserState } from './user-resource.ts';
import { assertSCIMUserAccepted } from './user-validation.ts';

/** Fails with `uniqueness` when another Better Auth user already has this email. */
export async function assertBetterAuthEmailAvailable(
  context: SCIMRequestContext,
  email: string,
  excludeUserId?: string,
): Promise<void> {
  const existing = await findBetterAuthUser(context.auth, context.store, { email });
  if (existing && existing.id !== excludeUserId) {
    throw createSCIMError('CONFLICT', {
      detail: 'A Better Auth User already uses this email',
      scimType: 'uniqueness',
    });
  }
}

/** Reads the linked Better Auth user a managed profile is written to. */
export async function requireLinkedBetterAuthUser(
  context: SCIMRequestContext,
  userId: string,
  detail = 'The linked Better Auth User no longer exists',
): Promise<BetterAuthUserRecord> {
  const user = await findBetterAuthUser(context.auth, context.store, { id: userId });
  if (!user) throw createSCIMError('CONFLICT', { detail });
  return user;
}

/** Loads the graph of the SCIM User's Better Auth user and returns the source as that snapshot holds it. */
export async function loadSourceGraph(
  context: SCIMRequestContext,
  source: SCIMUser,
): Promise<{ graph: IdentityGraph; current: SCIMUser }> {
  const graph = await IdentityGraph.load(context.store, [source.userId]);
  const current = graph.scimUsers.get(source.id);
  if (!current) throw new SCIMStaleReadError();
  return { graph, current };
}

/**
 * Plans the replacement of a retained SCIM User's writable state and the reconciliation of its
 * Better Auth user: the profile is written to the Better Auth user when this SCIM User manages it.
 * `identity.validateUser` accepts the new state first. A `reprovision` makes the batch roll back when
 * the source is no longer inactive.
 */
export async function planSCIMUserReplacement(
  context: SCIMRequestContext,
  graph: IdentityGraph,
  current: SCIMUser,
  state: SCIMUserState,
  operation: 'replace' | 'patch' | 'reprovision',
): Promise<{ plan: RequestPlan; updated: SCIMUser }> {
  const { connection, store, auth } = context;
  await assertSCIMUserKeysAvailable(
    store,
    connection,
    { userNameKey: state.userName.toLowerCase(), externalId: state.externalId },
    current.id,
  );
  await assertSCIMUserAccepted(context, { operation, state, current });
  const plan = new RequestPlan(store);
  planActiveConnectionFence(plan, connection);
  const subject = planSubjectLock(plan, graph, current.userId);
  if (operation === 'reprovision') {
    plan.expect(`EXISTS (SELECT 1 FROM ${q(store.tables.user)} WHERE id = ? AND active = 0)`, current.id);
  }
  if (subject.profileSourceId === current.id) {
    const user = await requireLinkedBetterAuthUser(context, current.userId);
    await assertBetterAuthEmailAvailable(context, state.primaryEmail, user.id);
    planBetterAuthUserProfileUpdate(plan, auth, user, { email: state.primaryEmail, name: state.displayName });
  }
  const updated = applySCIMUserState(state, plan.now, current);
  planSCIMUserUpdate(plan, updated);
  graph.putSCIMUser(updated);
  await planUserReconciliation(context.options, auth, plan, graph, {
    userId: current.userId,
    provisioningDomainIds: [connection.provisioningDomainId],
    identity: true,
  });
  return { plan, updated };
}
