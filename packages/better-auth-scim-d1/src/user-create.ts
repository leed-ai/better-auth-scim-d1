// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import {
  type BetterAuthUserRecord,
  planBetterAuthUserInsert,
  planBetterAuthUserProfileUpdate,
} from './better-auth-tables.ts';
import { assertSCIMConnectionWritable, planActiveConnectionFence } from './connection-binding.ts';
import { IdentityGraph } from './identity-graph.ts';
import { planUserReconciliation } from './identity-plan.ts';
import {
  assertSCIMUserInfoValid,
  planTombstoneConsumption,
  resolveSCIMIdentity,
} from './identity-resolution.ts';
import { RequestPlan } from './request-plan.ts';
import { createSCIMError } from './scim-error.ts';
import type { SCIMRequestContext } from './scim-runtime.ts';
import type { SCIMUser } from './scim-user-record.ts';
import {
  assertConnectionUserAvailable,
  assertSCIMUserKeysAvailable,
  assertUserConnectionDomainStable,
  findSCIMUserByExternalId,
  planSCIMUserInsert,
} from './scim-user-store.ts';
import { planClaimProfileSource, planSubjectLock } from './subject-plan.ts';
import { applySCIMUserState, type SCIMUserState } from './user-resource.ts';
import { assertSCIMUserAccepted } from './user-validation.ts';
import {
  assertBetterAuthEmailAvailable,
  loadSourceGraph,
  planSCIMUserReplacement,
  requireLinkedBetterAuthUser,
} from './user-writes-shared.ts';
import { runSCIMWrite } from './write-attempts.ts';

/**
 * Decides and commits one SCIM User creation. An inactive SCIM User that already owns the
 * externalId is reprovisioned in place, keeping its id and Better Auth user; otherwise the identity
 * is resolved (tombstone, `identity.resolveUser`), and the SCIM User, a new Better Auth user when
 * one is created, the subject, the profile write and every reconciliation commit in one batch.
 */
export async function createSCIMUserResource(
  context: SCIMRequestContext,
  state: SCIMUserState,
  resource: Parameters<typeof resolveSCIMIdentity>[1]['resource'],
): Promise<SCIMUser> {
  const { connection, store, auth } = context;
  const committed = await runSCIMWrite(async () => {
    await assertSCIMConnectionWritable(store, connection);
    await assertUserConnectionDomainStable(store, connection);
    if (state.externalId) {
      const retained = await findSCIMUserByExternalId(store, connection, state.externalId);
      if (retained?.active) {
        throw createSCIMError('CONFLICT', {
          detail: 'SCIM User externalId already exists',
          scimType: 'uniqueness',
        });
      }
      if (retained) {
        const { graph, current } = await loadSourceGraph(context, retained);
        const { plan, updated } = await planSCIMUserReplacement(
          context,
          graph,
          current,
          state,
          'reprovision',
        );
        await plan.commit();
        return { plan, scimUser: updated };
      }
    }
    const keys = { userNameKey: state.userName.toLowerCase(), externalId: state.externalId };
    await assertSCIMUserKeysAvailable(store, connection, keys);
    const { resolution, tombstone, afterCommit } = await resolveSCIMIdentity(context, {
      connectionId: connection.id,
      provisioningDomainId: connection.provisioningDomainId,
      resource,
    });
    await assertSCIMUserAccepted(context, {
      operation: 'create',
      state,
      ...(resolution.action === 'link' ? { userId: resolution.userId } : {}),
    });
    let linked: BetterAuthUserRecord | undefined;
    if (resolution.action === 'create') {
      await assertBetterAuthEmailAvailable(context, state.primaryEmail);
      await assertSCIMUserInfoValid(context, {
        email: state.primaryEmail.toLowerCase(),
        name: state.displayName,
      });
    } else {
      linked = await requireLinkedBetterAuthUser(
        context,
        resolution.userId,
        'The resolved Better Auth User does not exist',
      );
      await assertConnectionUserAvailable(store, connection, linked.id);
    }
    const graph = await IdentityGraph.load(store, linked ? [linked.id] : []);
    const plan = new RequestPlan(store);
    for (const callback of afterCommit) plan.afterCommit(callback);
    planActiveConnectionFence(plan, connection);
    const user =
      linked ??
      (await planBetterAuthUserInsert(plan, auth, { email: state.primaryEmail, name: state.displayName }));
    if (!linked) graph.markNewUser(user.id);
    const subject = planSubjectLock(plan, graph, user.id);
    const scimUser = applySCIMUserState(state, plan.now, { connection, userId: user.id });
    planSCIMUserInsert(plan, scimUser);
    graph.putSCIMUser(scimUser);
    if (resolution.action === 'create' || resolution.profile === 'manage') {
      planClaimProfileSource(plan, subject, scimUser.id);
      if (linked) {
        await assertBetterAuthEmailAvailable(context, state.primaryEmail, linked.id);
        planBetterAuthUserProfileUpdate(plan, auth, linked, {
          email: state.primaryEmail,
          name: state.displayName,
        });
      }
    }
    if (tombstone && state.externalId) planTombstoneConsumption(plan, connection.id, state.externalId);
    await planUserReconciliation(context.options, auth, plan, graph, {
      userId: user.id,
      provisioningDomainIds: [connection.provisioningDomainId],
      identity: true,
    });
    await plan.commit();
    return { plan, scimUser };
  });
  await committed.plan.runAfterCommit(context.auth.logger);
  return committed.scimUser;
}
