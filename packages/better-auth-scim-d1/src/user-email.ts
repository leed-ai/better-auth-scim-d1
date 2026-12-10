// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-email.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMEmail } from './user-resource-types.ts';

/** Create a case-insensitive identity for one complex email value. */
export function createSCIMEmailTupleKey(email: Pick<SCIMEmail, 'type' | 'value'>): string {
  return JSON.stringify([email.type?.trim().toLowerCase() ?? null, email.value.trim().toLowerCase()]);
}

/** Serialize the 1.7 compatibility mirror for canonical email values. */
export function serializeSCIMEmails(emails: readonly SCIMEmail[]): string {
  return JSON.stringify(emails);
}
