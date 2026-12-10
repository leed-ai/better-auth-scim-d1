// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/group-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { canonicalizeSCIMAttributeNames, canonicalizeSCIMResourceAttributeNames } from './attribute-names.ts';
import { SCIMGroupResourceSchema } from './group-schemas.ts';
import { stripSCIMCoreAttributePrefix } from './resource-schema-registry.ts';

export function normalizeGroupPatchPath(path: string): string {
  return stripSCIMCoreAttributePrefix('Group', path.trim());
}

const SCIM_GROUP_MEMBER_ATTRIBUTES =
  SCIMGroupResourceSchema.attributes.find((attribute) => attribute.name === 'members')?.subAttributes ?? [];

/** Rewrite a Group PATCH value's attribute keys to the names its target declares. */
export function canonicalizeSCIMGroupPatchValue(path: string | undefined, value: unknown): unknown {
  if (!path) return canonicalizeSCIMResourceAttributeNames('Group', value);
  return normalizeGroupPatchPath(path).toLowerCase() === 'members'
    ? canonicalizeSCIMAttributeNames(value, SCIM_GROUP_MEMBER_ATTRIBUTES)
    : value;
}
