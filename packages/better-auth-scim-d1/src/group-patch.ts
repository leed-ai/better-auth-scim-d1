// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/group-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import * as z from 'zod';

import { normalizeGroupPatchPath } from './group-patch-values.ts';
import { SCIM_MAX_GROUP_MEMBERS } from './group-schemas.ts';
import type { SCIMPatchValueTarget } from './null-attributes.ts';
import type { SCIMGroup } from './scim-group-record.ts';
import { createSCIMError } from './scim-error.ts';

const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const patchSCIMGroupBodySchema = z.object({
  schemas: z.array(z.literal(SCIM_PATCH_SCHEMA)).length(1, 'schemas must contain only the PatchOp schema'),
  // An empty array is a valid no-op PATCH (Microsoft Entra sends one).
  Operations: z.array(
    z.object({
      op: z
        .string()
        .toLowerCase()
        .default('replace')
        .pipe(z.enum(['replace', 'add', 'remove'])),
      path: z.string().optional(),
      value: z.unknown().optional(),
    }),
  ),
});

const GROUP_MEMBER_VALUE_PATH = /^members\s*\[\s*value\s+eq\s+("(?:\\.|[^"\\])*")\s*\]$/i;

export function normalizeGroupMemberIds(
  members: Array<{
    value?: string;
    type?: string;
  }>,
): string[] {
  const memberIds = new Set<string>();
  for (const member of members) {
    if (!member.value?.trim() || (member.type !== undefined && member.type.toLowerCase() !== 'user')) {
      throw createSCIMError('BAD_REQUEST', {
        detail: 'Group members must reference a SCIM User',
        scimType: 'invalidValue',
      });
    }
    memberIds.add(member.value);
  }
  return [...memberIds];
}

export function assertGroupMemberCount(memberCount: number): void {
  if (memberCount <= SCIM_MAX_GROUP_MEMBERS) return;
  throw createSCIMError('BAD_REQUEST', {
    detail: `Groups cannot contain more than ${SCIM_MAX_GROUP_MEMBERS} direct members`,
    scimType: 'invalidValue',
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readPatchMemberIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw createSCIMError('BAD_REQUEST', {
      detail: 'members must be an array',
      scimType: 'invalidValue',
    });
  }
  assertGroupMemberCount(value.length);
  const members = value.map((member) => {
    if (!isRecord(member)) {
      throw createSCIMError('BAD_REQUEST', {
        detail: 'Group members must reference a SCIM User',
        scimType: 'invalidValue',
      });
    }
    return {
      value: typeof member.value === 'string' ? member.value : undefined,
      type: typeof member.type === 'string' ? member.type : undefined,
    };
  });
  return normalizeGroupMemberIds(members);
}

function readMemberIdFromValuePath(path: string): string | undefined {
  const quotedMemberId = normalizeGroupPatchPath(path).match(GROUP_MEMBER_VALUE_PATH)?.[1];
  if (!quotedMemberId) return undefined;
  try {
    const memberId: unknown = JSON.parse(quotedMemberId);
    return typeof memberId === 'string' && memberId ? memberId : undefined;
  } catch {
    return undefined;
  }
}

export function resolveSCIMGroupPatchValueTarget(path: string): SCIMPatchValueTarget {
  const normalizedPath = normalizeGroupPatchPath(path).toLowerCase();
  if (normalizedPath === 'members') return { kind: 'entries' };
  // A pathless Group PATCH ignores `schemas` and `meta`, so their null values are ignored too.
  if (normalizedPath === 'schemas' || normalizedPath === 'meta') {
    return { kind: 'readOnly' };
  }
  return { kind: 'value' };
}

export interface IncrementalMembershipPatch {
  desiredMembershipByUserId: ReadonlyMap<string, boolean>;
  memberIdsToValidate: readonly string[];
}

export function parseIncrementalMembershipPatch(
  operations: z.infer<typeof patchSCIMGroupBodySchema>['Operations'],
): IncrementalMembershipPatch | undefined {
  const desiredMembershipByUserId = new Map<string, boolean>();
  const memberIdsToValidate = new Set<string>();

  for (const operation of operations) {
    const path = operation.path?.trim();
    if (!path) return undefined;
    const normalizedPath = normalizeGroupPatchPath(path);
    if (normalizedPath.toLowerCase() === 'members') {
      if (operation.op === 'replace' || operation.value === undefined) {
        return undefined;
      }
      const memberIds = readPatchMemberIds(operation.value);
      const desired = operation.op === 'add';
      for (const memberId of memberIds) {
        desiredMembershipByUserId.set(memberId, desired);
        if (desired) memberIdsToValidate.add(memberId);
      }
      continue;
    }

    const valuePathMemberId = readMemberIdFromValuePath(path);
    if (operation.op !== 'remove' || !valuePathMemberId) return undefined;
    desiredMembershipByUserId.set(valuePathMemberId, false);
  }

  return {
    desiredMembershipByUserId,
    memberIdsToValidate: [...memberIdsToValidate],
  };
}

function readPatchString(value: unknown, attribute: string): string {
  const scalar = Array.isArray(value) && value.length === 1 ? value[0] : value;
  if (typeof scalar !== 'string' || !scalar.trim()) {
    throw createSCIMError('BAD_REQUEST', {
      detail: `${attribute} must be a non-empty string`,
      scimType: 'invalidValue',
    });
  }
  return scalar.trim();
}

export function applyGroupPatch(
  group: SCIMGroup,
  currentMemberIds: string[],
  operations: z.infer<typeof patchSCIMGroupBodySchema>['Operations'],
): {
  displayName: string;
  externalId: string | undefined;
  memberIds: string[];
} {
  const memberIds = new Set(currentMemberIds);
  let displayName = group.displayName;
  let externalId = group.externalId ?? undefined;

  function applyAttribute(op: 'add' | 'remove' | 'replace', path: string, value: unknown): void {
    const normalizedPath = normalizeGroupPatchPath(path).toLowerCase();
    if (
      normalizedPath === 'id' ||
      normalizedPath === 'schemas' ||
      normalizedPath === 'meta' ||
      normalizedPath.startsWith('meta.')
    ) {
      throw createSCIMError('BAD_REQUEST', {
        detail: `${path} is read-only`,
        scimType: 'mutability',
      });
    }
    if (normalizedPath === 'displayname') {
      if (op === 'remove') {
        throw createSCIMError('BAD_REQUEST', {
          detail: 'displayName is required and cannot be removed',
          scimType: 'mutability',
        });
      }
      displayName = readPatchString(value, 'displayName');
      return;
    }
    if (normalizedPath === 'externalid') {
      externalId = op === 'remove' ? undefined : readPatchString(value, 'externalId');
      return;
    }

    throw createSCIMError('BAD_REQUEST', {
      detail: 'Unsupported Group PATCH path',
      scimType: 'invalidPath',
    });
  }

  for (const operation of operations) {
    const path = operation.path?.trim();
    if (!path) {
      if (operation.op === 'remove') {
        throw createSCIMError('BAD_REQUEST', {
          detail: 'A pathless remove operation has no target',
          scimType: 'noTarget',
        });
      }
      if (!isRecord(operation.value)) {
        throw createSCIMError('BAD_REQUEST', {
          detail: 'A pathless Group PATCH value must be an object',
          scimType: 'invalidValue',
        });
      }
      for (const [attribute, value] of Object.entries(operation.value)) {
        const normalizedAttribute = attribute.toLowerCase();
        if (normalizedAttribute === 'id') {
          if (value !== group.id) {
            throw createSCIMError('BAD_REQUEST', {
              detail: 'A Group PATCH cannot change id',
              scimType: 'mutability',
            });
          }
          continue;
        }
        if (normalizedAttribute === 'schemas' || normalizedAttribute === 'meta') {
          continue;
        }
        if (normalizedAttribute === 'members') {
          const patchMemberIds = readPatchMemberIds(value);
          if (operation.op === 'replace') memberIds.clear();
          for (const memberId of patchMemberIds) memberIds.add(memberId);
          continue;
        }
        applyAttribute(operation.op, attribute, value);
      }
      continue;
    }
    if (normalizeGroupPatchPath(path).toLowerCase() === 'members') {
      if (operation.op === 'add') {
        for (const memberId of readPatchMemberIds(operation.value)) {
          memberIds.add(memberId);
        }
        continue;
      }
      if (operation.op === 'replace') {
        memberIds.clear();
        for (const memberId of readPatchMemberIds(operation.value)) {
          memberIds.add(memberId);
        }
        continue;
      }
      if (operation.value === undefined) {
        memberIds.clear();
        continue;
      }
      for (const memberId of readPatchMemberIds(operation.value)) {
        memberIds.delete(memberId);
      }
      continue;
    }

    const valuePathMemberId = path ? readMemberIdFromValuePath(path) : undefined;
    if (operation.op === 'remove' && valuePathMemberId) {
      memberIds.delete(valuePathMemberId);
      continue;
    }

    applyAttribute(operation.op, path, operation.value);
  }
  assertGroupMemberCount(memberIds.size);
  return { displayName, externalId, memberIds: [...memberIds] };
}
