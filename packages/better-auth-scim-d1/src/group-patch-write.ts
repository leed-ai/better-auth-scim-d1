// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/group-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type * as z from 'zod';

import {
  applyGroupPatch,
  assertGroupMemberCount,
  parseIncrementalMembershipPatch,
  type patchSCIMGroupBodySchema,
  resolveSCIMGroupPatchValueTarget,
} from './group-patch.ts';
import { assertConnectionOwnsUsers, assertGroupKeysAvailable, findMemberUserIds } from './group-store.ts';
import { commitGroupState, requireGroupSnapshot } from './group-writes.ts';
import { expandSCIMPatchNullValues } from './null-attributes.ts';
import type { SCIMGroup } from './scim-group-record.ts';
import type { SCIMRequestContext } from './scim-runtime.ts';
import { runSCIMWrite } from './write-attempts.ts';

type GroupOperations = z.infer<typeof patchSCIMGroupBodySchema>['Operations'];

/**
 * Decides and commits a Group PATCH. Pure member add/remove operations apply as a delta against the
 * Group's current members; any other operation applies to the whole Group. Only the Better Auth
 * users whose memberships changed are reconciled, plus every member when the Group's displayName or
 * externalId (a role mapping source) changed. A PATCH that changes nothing writes nothing.
 */
export async function patchSCIMGroupResource(
  context: SCIMRequestContext,
  groupId: string,
  rawOperations: GroupOperations,
): Promise<SCIMGroup> {
  const operations = expandSCIMPatchNullValues(rawOperations, resolveSCIMGroupPatchValueTarget);
  const incremental = parseIncrementalMembershipPatch(operations);
  return await runSCIMWrite(async () => {
    const snapshot = await requireGroupSnapshot(context, groupId);
    const { group } = snapshot;
    if (incremental) {
      const members = new Set(snapshot.memberIds);
      for (const [memberId, desired] of incremental.desiredMembershipByUserId) {
        if (desired) members.add(memberId);
        else members.delete(memberId);
      }
      assertGroupMemberCount(members.size);
      const changed = [...incremental.desiredMembershipByUserId].some(
        ([memberId, desired]) => desired !== snapshot.memberIds.includes(memberId),
      );
      const state = {
        displayName: group.displayName,
        externalId: group.externalId ?? undefined,
        memberIds: [...members],
      };
      if (!changed) {
        const toValidate = incremental.memberIdsToValidate;
        assertConnectionOwnsUsers(
          await findMemberUserIds(context.store, context.connection.id, toValidate),
          toValidate,
        );
        return group;
      }
      return await commitGroupState(context, snapshot, state);
    }
    const patch = applyGroupPatch(group, [...snapshot.memberIds], operations);
    const state = {
      displayName: patch.displayName,
      externalId: patch.externalId,
      memberIds: patch.memberIds,
    };
    await assertGroupKeysAvailable(
      context.store,
      context.connection,
      { displayNameKey: state.displayName.toLowerCase(), externalId: state.externalId },
      group.id,
    );
    const metadataChanged =
      patch.displayName !== group.displayName || patch.externalId !== (group.externalId ?? undefined);
    const current = new Set(snapshot.memberIds);
    const membersChanged =
      patch.memberIds.length !== current.size || patch.memberIds.some((memberId) => !current.has(memberId));
    if (!metadataChanged && !membersChanged) return group;
    return await commitGroupState(context, snapshot, state, metadataChanged ? patch.memberIds : []);
  });
}
