// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-patch.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import * as z from 'zod';
import type { SCIMCanonicalEmail, SCIMEmail, SCIMName } from './user-resource-types.ts';
import { createSCIMError } from './scim-error.ts';
import { createSCIMEmailTupleKey } from './user-email.ts';
import { normalizeSCIMEmails } from './user-profile.ts';
import { hasUniqueSCIMDefinedTypes } from './user-schema-values.ts';
import { type SCIMUserPatchState, patchEmailSchema, scimEmailValueSchema } from './user-patch-state.ts';
import { isRecord } from './user-patch-state.ts';

export function invalidPatchValue(detail: string): never {
  throw createSCIMError('BAD_REQUEST', {
    detail,
    scimType: 'invalidValue',
  });
}

/**
 * Unwrap a PATCH operation value Microsoft Entra sent as a single-element
 * array for what is actually a single-valued attribute.
 */
export function unwrapSinglePatchValue(value: unknown): unknown {
  return Array.isArray(value) && value.length === 1 ? value[0] : value;
}

export function readNonEmptyString(value: unknown, attribute: string): string {
  const scalar = unwrapSinglePatchValue(value);
  if (typeof scalar !== 'string' || !scalar.trim()) {
    return invalidPatchValue(`${attribute} must be a non-empty string`);
  }
  return scalar.trim();
}

export function readEmail(value: unknown): string {
  const parsed = scimEmailValueSchema.safeParse(value);
  if (!parsed.success) return invalidPatchValue('emails.value must be an email');
  return parsed.data.toLowerCase();
}

export function readEmailValues(value: unknown): SCIMEmail[] {
  const parsed = z.array(patchEmailSchema).min(1).max(20).safeParse(value);
  if (!parsed.success) {
    return invalidPatchValue('emails must contain between 1 and 20 valid emails');
  }
  return parsed.data;
}

export function readEmailSet(value: unknown, userName: string): SCIMCanonicalEmail[] {
  const emails = readEmailValues(value);
  if (emails.filter((email) => email.primary).length > 1) {
    return invalidPatchValue('emails cannot contain multiple primary values');
  }
  if (new Set(emails.map(createSCIMEmailTupleKey)).size !== emails.length) {
    return invalidPatchValue('emails cannot contain duplicate type and value pairs');
  }
  if (!hasUniqueSCIMDefinedTypes(emails)) {
    return invalidPatchValue('emails cannot contain duplicate defined types');
  }
  return normalizeSCIMEmails(userName, emails);
}

export function readName(value: unknown): Partial<SCIMName> {
  if (!isRecord(value)) return invalidPatchValue('name must be an object');
  const name: Partial<SCIMName> = {};
  for (const [attribute, attributeValue] of Object.entries(value)) {
    switch (attribute.toLowerCase()) {
      case 'formatted':
        name.formatted = readNonEmptyString(attributeValue, 'name.formatted');
        break;
      case 'givenname':
        name.givenName = readNonEmptyString(attributeValue, 'name.givenName');
        break;
      case 'familyname':
        name.familyName = readNonEmptyString(attributeValue, 'name.familyName');
        break;
      case 'middlename':
        name.middleName = readNonEmptyString(attributeValue, 'name.middleName');
        break;
      case 'honorificprefix':
        name.honorificPrefix = readNonEmptyString(attributeValue, 'name.honorificPrefix');
        break;
      case 'honorificsuffix':
        name.honorificSuffix = readNonEmptyString(attributeValue, 'name.honorificSuffix');
        break;
      default:
        throw createSCIMError('BAD_REQUEST', {
          detail: `User attribute name.${attribute} is not supported`,
          scimType: 'invalidPath',
        });
    }
  }
  return name;
}

export function rejectReadOnlyAttribute(attribute: string): never {
  throw createSCIMError('BAD_REQUEST', {
    detail: `${attribute} is read-only`,
    scimType: 'mutability',
  });
}

export function setFormattedName(state: SCIMUserPatchState, formattedName: string): void {
  const displayNameWasDerived = state.displayName === state.formattedName;
  state.formattedName = formattedName;
  if (displayNameWasDerived) state.displayName = formattedName;
}

export function composeName(state: SCIMUserPatchState): string {
  return [state.givenName, state.familyName].filter(Boolean).join(' ');
}

export function setNamePart(
  state: SCIMUserPatchState,
  attribute: 'familyName' | 'givenName' | 'honorificPrefix' | 'honorificSuffix' | 'middleName',
  value: string | undefined,
): void {
  state[attribute] = value;
}

export function setEmails(state: SCIMUserPatchState, emails: readonly SCIMEmail[]): void {
  state.emails = readEmailSet(emails, state.userName);
  state.primaryEmail =
    state.emails.find((email) => email.primary)?.value ??
    state.emails[0]?.value ??
    invalidPatchValue('emails must contain at least one value');
}

export function coalesceEmailTuples(emails: readonly SCIMEmail[]): SCIMEmail[] {
  const byTuple = new Map<string, SCIMEmail>();
  for (const email of emails) {
    const key = createSCIMEmailTupleKey(email);
    const existing = byTuple.get(key);
    if (!existing) {
      byTuple.set(key, email);
      continue;
    }
    if (email.primary && !existing.primary) {
      byTuple.set(key, { ...existing, primary: true });
    }
  }
  return [...byTuple.values()];
}

export function addEmails(state: SCIMUserPatchState, value: unknown): void {
  const additions = coalesceEmailTuples(
    readEmailValues(value).map((email) => ({
      value: email.value.trim().toLowerCase(),
      ...(email.type?.trim() ? { type: email.type.trim().toLowerCase() } : {}),
      primary: email.primary === true,
    })),
  );
  if (additions.filter((email) => email.primary).length > 1) {
    invalidPatchValue('emails cannot contain multiple primary values');
  }
  const existingTupleKeys = new Set(state.emails.map(createSCIMEmailTupleKey));
  const newEmails = additions.filter((email) => !existingTupleKeys.has(createSCIMEmailTupleKey(email)));
  if (newEmails.length === 0) return;

  const existingEmails = newEmails.some((email) => email.primary)
    ? state.emails.map((email) => ({ ...email, primary: false }))
    : state.emails;
  setEmails(state, [...existingEmails, ...newEmails]);
}

export function replaceAllEmailValues(state: SCIMUserPatchState, value: unknown): void {
  const replacement = readEmail(value);
  setEmails(
    state,
    state.emails.map((email) => ({ ...email, value: replacement })),
  );
}

export function replaceSelectedEmail(state: SCIMUserPatchState, selector: string, value: unknown): void {
  const replacement = readEmail(value);
  const matches = (email: SCIMEmail) => email.type === selector;
  const hasSelection = state.emails.some(matches);
  // A selector miss appends the email: Entra replaces addresses it has not created yet.
  if (!hasSelection) {
    setEmails(state, [...state.emails, { value: replacement, type: selector, primary: false }]);
    return;
  }
  const emails = state.emails.map((email) => (matches(email) ? { ...email, value: replacement } : email));
  setEmails(state, emails);
}

/** Replace the currently primary email's value, keeping `primary` on it. */
export function replacePrimaryEmail(state: SCIMUserPatchState, value: unknown): void {
  const replacement = readEmail(value);
  if (!state.emails.some((email) => email.primary)) {
    throw createSCIMError('BAD_REQUEST', {
      detail: 'No primary email matches the PATCH path',
      scimType: 'noTarget',
    });
  }
  setEmails(
    state,
    state.emails.map((email) => (email.primary ? { ...email, value: replacement } : email)),
  );
}
