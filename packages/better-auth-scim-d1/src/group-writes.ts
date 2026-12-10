// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/group-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { generateId } from '@better-auth/core/utils/id';

import { assertSCIMConnectionWritable } from './connection-binding.ts';
import {
  loadMembershipGraph,
  planMembershipReconciliation,
  startGroupPlan,
} from './group-membership-plan.ts';
import { assertGroupMemberCount } from './group-patch.ts';
import {
  assertConnectionOwnsUsers,
  assertGroupConnectionDomainStable,
  assertGroupKeysAvailable,
  findSCIMGroupWithMembers,
  groupNotFound,
  planGroupInsert,
  planGroupLock,
  planGroupMetadataUpdate,
  planMembershipChanges,
} from './group-store.ts';
import { createSCIMOrderKey } from './resource-key.ts';
import { createSCIMError } from './scim-error.ts';
import type { SCIMGroup } from './scim-group-record.ts';
import type { SCIMRequestContext } from './scim-runtime.ts';
import { quoteIdentifier as q } from './tables.ts';
import { runSCIMWrite } from './write-attempts.ts';

/** A Group's writable state as a request decides it. */
export interface SCIMGroupState {
  readonly displayName: string;
  readonly externalId: string | undefined;
  readonly memberIds: readonly string[];
}

export function requireDisplayName(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) {
    throw createSCIMError('BAD_REQUEST', { detail: 'displayName cannot be empty', scimType: 'invalidValue' });
  }
  return trimmed;
}

const keysOf = (state: SCIMGroupState) => ({
  displayNameKey: state.displayName.toLowerCase(),
  externalId: state.externalId,
});

/** Reads the Group or answers 404, after checking the connection may still write. */
export async function requireGroupSnapshot(context: SCIMRequestContext, groupId: string) {
  await assertSCIMConnectionWritable(context.store, context.connection);
  return (await findSCIMGroupWithMembers(context.store, context.connection, groupId)) ?? groupNotFound();
}

/**
 * Plans and commits a Group's new state against the snapshot it was decided from: the Group row,
 * the membership delta, and the projection of every Better Auth user the change affects, in one
 * batch guarded by the Group's revision. `affected` adds SCIM Users to reconcile beyond the delta.
 */
export async function commitGroupState(
  context: SCIMRequestContext,
  snapshot: { group: SCIMGroup; memberIds: readonly string[] },
  state: SCIMGroupState,
  affected: Iterable<string> = [],
): Promise<SCIMGroup> {
  const current = new Set(snapshot.memberIds);
  const requested = new Set(state.memberIds);
  const added = [...requested].filter((id) => !current.has(id));
  const removed = [...current].filter((id) => !requested.has(id));
  const { graph, owners } = await loadMembershipGraph(
    context,
    [...requested, ...removed],
    [snapshot.group.id],
  );
  assertConnectionOwnsUsers(owners, added);
  const plan = startGroupPlan(context);
  planGroupLock(plan, snapshot.group);
  const updated: SCIMGroup = {
    ...snapshot.group,
    displayName: state.displayName,
    displayNameKey: state.displayName.toLowerCase(),
    externalId: state.externalId ?? null,
    revision: snapshot.group.revision + 1,
    updatedAt: plan.now,
  };
  planGroupMetadataUpdate(plan, updated);
  planMembershipChanges(plan, updated, added, removed);
  graph.putGroup(updated);
  for (const id of added) graph.setMembership(updated.id, id, true);
  for (const id of removed) graph.setMembership(updated.id, id, false);
  await planMembershipReconciliation(context, plan, graph, owners, [...affected, ...added, ...removed]);
  await plan.commit();
  await plan.runAfterCommit(context.auth.logger);
  return updated;
}

/** Decides and commits a Group creation with its initial members. */
export async function createSCIMGroupResource(
  context: SCIMRequestContext,
  state: SCIMGroupState,
): Promise<SCIMGroup> {
  assertGroupMemberCount(state.memberIds.length);
  return await runSCIMWrite(async () => {
    const { store, connection } = context;
    await assertSCIMConnectionWritable(store, connection);
    await assertGroupConnectionDomainStable(store, connection);
    await assertGroupKeysAvailable(store, connection, keysOf(state));
    const { graph, owners } = await loadMembershipGraph(context, state.memberIds);
    assertConnectionOwnsUsers(owners, state.memberIds);
    const plan = startGroupPlan(context);
    const group: SCIMGroup = {
      id: generateId(32),
      connectionId: connection.id,
      provisioningDomainId: connection.provisioningDomainId,
      displayName: state.displayName,
      displayNameKey: state.displayName.toLowerCase(),
      externalId: state.externalId ?? null,
      revision: 0,
      orderKey: createSCIMOrderKey(plan.now),
      createdAt: plan.now,
      updatedAt: plan.now,
    };
    planGroupInsert(plan, group);
    planMembershipChanges(plan, group, state.memberIds, []);
    graph.putGroup(group);
    for (const id of state.memberIds) graph.setMembership(group.id, id, true);
    await planMembershipReconciliation(context, plan, graph, owners, state.memberIds);
    await plan.commit();
    await plan.runAfterCommit(context.auth.logger);
    return group;
  });
}

/** Decides and commits a PUT: the Group's displayName, externalId and complete member list are replaced. */
export async function replaceSCIMGroupResource(
  context: SCIMRequestContext,
  groupId: string,
  state: SCIMGroupState,
): Promise<SCIMGroup> {
  assertGroupMemberCount(state.memberIds.length);
  return await runSCIMWrite(async () => {
    const snapshot = await requireGroupSnapshot(context, groupId);
    await assertGroupKeysAvailable(context.store, context.connection, keysOf(state), snapshot.group.id);
    return await commitGroupState(context, snapshot, state, state.memberIds);
  });
}

/** Decides and commits a DELETE: the Group and its memberships go, and its members' projections are recomputed. */
export async function deleteSCIMGroupResource(context: SCIMRequestContext, groupId: string): Promise<void> {
  await runSCIMWrite(async () => {
    const snapshot = await requireGroupSnapshot(context, groupId);
    const { graph, owners } = await loadMembershipGraph(context, snapshot.memberIds, [snapshot.group.id]);
    const plan = startGroupPlan(context);
    planGroupLock(plan, snapshot.group);
    planMembershipChanges(plan, snapshot.group, [], snapshot.memberIds);
    plan.add(plan.prepare(`DELETE FROM ${q(context.store.tables.group)} WHERE id = ?`, snapshot.group.id));
    graph.removeGroup(snapshot.group.id);
    await planMembershipReconciliation(context, plan, graph, owners, snapshot.memberIds);
    await plan.commit();
    await plan.runAfterCommit(context.auth.logger);
  });
}
