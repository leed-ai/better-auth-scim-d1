// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-attributes.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMUser } from './scim-user-record.ts';
import { createSCIMError } from './scim-error.ts';
import type { SCIMCanonicalUserAttributes } from './user-schemas.ts';
import { SCIM_MAX_SERIALIZED_USER_ATTRIBUTES_LENGTH } from './user-schema-values.ts';
import { SCIMCanonicalUserAttributesSchema } from './user-schemas.ts';

function invalidStoredUserAttributes(): never {
  throw createSCIMError('INTERNAL_SERVER_ERROR', {
    detail: 'Stored SCIM User attribute state is invalid',
  });
}

/** Serialize one validated, bounded canonical User attribute payload. */
export function serializeSCIMUserAttributes(attributes: SCIMCanonicalUserAttributes): string {
  const parsed = SCIMCanonicalUserAttributesSchema.safeParse(attributes);
  if (!parsed.success) return invalidStoredUserAttributes();
  const serialized = JSON.stringify(parsed.data);
  if (serialized.length > SCIM_MAX_SERIALIZED_USER_ATTRIBUTES_LENGTH) {
    return invalidStoredUserAttributes();
  }
  return serialized;
}

/** Read and validate one complete canonical User attribute payload. */
export function readSCIMUserAttributes(
  user: Pick<SCIMUser, 'serializedAttributes'>,
): SCIMCanonicalUserAttributes {
  if (user.serializedAttributes.length > SCIM_MAX_SERIALIZED_USER_ATTRIBUTES_LENGTH) {
    return invalidStoredUserAttributes();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(user.serializedAttributes);
  } catch {
    return invalidStoredUserAttributes();
  }
  const attributes = SCIMCanonicalUserAttributesSchema.safeParse(parsed);
  if (!attributes.success) return invalidStoredUserAttributes();
  return attributes.data;
}
