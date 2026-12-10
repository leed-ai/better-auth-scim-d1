// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-patch.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import * as z from 'zod';
import type { SCIMCanonicalEmail } from './user-resource-types.ts';
import type { SCIMUser } from './scim-user-record.ts';
import { readSCIMUserAttributes } from './user-attributes.ts';
import type { SCIMCanonicalUserAttributes } from './user-schemas.ts';

export const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const EMAIL_TYPE_VALUE_PATH = /^emails\s*\[\s*type\s+eq\s+"([^"]+)"\s*\]\s*\.\s*value$/i;
/** Matches Microsoft Entra's `emails[primary eq true].value` PATCH path. */
export const EMAIL_PRIMARY_VALUE_PATH = /^emails\s*\[\s*primary\s+eq\s+"?true"?\s*\]\s*\.\s*value$/i;
export const scimEmailValueSchema = z.email().max(254);

export const patchSCIMUserBodySchema = z.object({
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

export const patchEmailSchema = z.object({
  value: scimEmailValueSchema,
  primary: z.boolean().optional(),
  type: z.string().trim().min(1).optional(),
});

/** Complete canonical User state produced by an ordered SCIM PATCH. */
export interface SCIMUserPatchState {
  userName: string;
  primaryEmail: string;
  emails: SCIMCanonicalEmail[];
  displayName: string;
  formattedName: string;
  givenName: string | undefined;
  familyName: string | undefined;
  middleName: string | undefined;
  honorificPrefix: string | undefined;
  honorificSuffix: string | undefined;
  externalId: string | undefined;
  active: boolean;
  attributes: SCIMCanonicalUserAttributes;
}

export function createComparableSCIMPatchValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(createComparableSCIMPatchValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, createComparableSCIMPatchValue(item)]),
  );
}

/** Whether an applied PATCH changes the canonical persisted User resource. */
export function scimUserPatchChangesState(user: SCIMUser, state: SCIMUserPatchState): boolean {
  const attributes = readSCIMUserAttributes(user);
  return (
    user.userName !== state.userName ||
    user.primaryEmail !== state.primaryEmail ||
    JSON.stringify(createComparableSCIMPatchValue(attributes.emails)) !==
      JSON.stringify(createComparableSCIMPatchValue(state.emails)) ||
    user.displayName !== state.displayName ||
    attributes.name.formatted !== state.formattedName ||
    attributes.name.givenName !== state.givenName ||
    attributes.name.familyName !== state.familyName ||
    attributes.name.middleName !== state.middleName ||
    attributes.name.honorificPrefix !== state.honorificPrefix ||
    attributes.name.honorificSuffix !== state.honorificSuffix ||
    (user.externalId ?? undefined) !== state.externalId ||
    user.active !== state.active ||
    JSON.stringify(createComparableSCIMPatchValue(attributes)) !==
      JSON.stringify(createComparableSCIMPatchValue(state.attributes))
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
