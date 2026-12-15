// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type * as z from 'zod';

import { assertSCIMConnectionWritable, planActiveConnectionFence } from './connection-binding.ts';
import { planUserReconciliation } from './identity-plan.ts';
import { planTombstonePreservation } from './identity-resolution.ts';
import { RequestPlan } from './request-plan.ts';
import type { SCIMRequestContext } from './scim-runtime.ts';
import type { SCIMUser } from './scim-user-record.ts';
import { findSCIMUser, planSCIMUserDelete } from './scim-user-store.ts';
import { planProfileSource, planSubjectLock } from './subject-plan.ts';
import { quoteIdentifier as q } from './tables.ts';
import { applySCIMUserPatch } from './user-patch.ts';
import type { patchSCIMUserBodySchema } from './user-patch-state.ts';
import { scimUserPatchChangesState } from './user-patch-state.ts';
import { type SCIMUserState, userNotFound } from './user-resource.ts';
import { loadSourceGraph, planSCIMUserReplacement } from './user-writes-shared.ts';
import { runSCIMWrite } from './write-attempts.ts';

async function requireSource(context: SCIMRequestContext, scimUserId: string): Promise<SCIMUser> {
  await assertSCIMConnectionWritable(context.store, context.connection);
  return (await findSCIMUser(context.store, context.connection, scimUserId)) ?? userNotFound();
}

/** Decides and commits a PUT: the SCIM User's complete writable state is replaced. */
export async function replaceSCIMUserResource(
  context: SCIMRequestContext,
  scimUserId: string,
  state: SCIMUserState,
): Promise<SCIMUser> {
  const committed = await runSCIMWrite(async () => {
    const { graph, current } = await loadSourceGraph(context, await requireSource(context, scimUserId));
    const { plan, updated } = await planSCIMUserReplacement(context, graph, current, state, 'replace');
    await plan.commit();
    return { plan, scimUser: updated };
  });
  await committed.plan.runAfterCommit(context.auth.logger);
  return committed.scimUser;
}

/** Decides and commits a PATCH: the ordered operations apply to the stored state; a PATCH that changes nothing writes nothing. */
export async function patchSCIMUserResource(
  context: SCIMRequestContext,
  scimUserId: string,
  operations: z.infer<typeof patchSCIMUserBodySchema>['Operations'],
): Promise<SCIMUser> {
  const committed = await runSCIMWrite(async () => {
    const { graph, current } = await loadSourceGraph(context, await requireSource(context, scimUserId));
    const patched = applySCIMUserPatch(current, operations);
    if (!scimUserPatchChangesState(current, patched)) return { plan: undefined, scimUser: current };
    const { plan, updated } = await planSCIMUserReplacement(context, graph, current, patched, 'patch');
    await plan.commit();
    return { plan, scimUser: updated };
  });
  await committed.plan?.runAfterCommit(context.auth.logger);
  return committed.scimUser;
}

/**
 * Decides and commits a DELETE: the SCIM User, its memberships and grants go, the externalId link is
 * kept as a tombstone, the Groups it belonged to are marked modified, and its Better Auth user (which
 * is never deleted) is reconciled.
 */
export async function deleteSCIMUserResource(context: SCIMRequestContext, scimUserId: string): Promise<void> {
  const { store, connection, auth } = context;
  const committed = await runSCIMWrite(async () => {
    const { graph, current } = await loadSourceGraph(context, await requireSource(context, scimUserId));
    const plan = new RequestPlan(store);
    planActiveConnectionFence(plan, connection);
    const subject = planSubjectLock(plan, graph, current.userId);
    const groups = q(store.tables.group);
    for (const group of graph.groupsOf(current.id)) {
      plan.expect(`(SELECT revision FROM ${groups} WHERE id = ?) = ?`, group.id, group.revision);
      plan.add(
        plan.prepare(
          `UPDATE ${groups} SET revision = revision + 1, updated_at = ? WHERE id = ?`,
          plan.timestamp,
          group.id,
        ),
      );
    }
    planTombstonePreservation(plan, current, subject.profileSourceId === current.id);
    planSCIMUserDelete(plan, current);
    graph.removeSCIMUser(current.id);
    if (subject.profileSourceId === current.id) planProfileSource(plan, subject, null);
    await planUserReconciliation(context.options, auth, plan, graph, {
      userId: current.userId,
      provisioningDomainIds: [current.provisioningDomainId],
      identity: true,
    });
    await plan.commit();
    return plan;
  });
  await committed.runAfterCommit(context.auth.logger);
}
