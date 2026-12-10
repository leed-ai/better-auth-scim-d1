// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-patch.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type * as z from 'zod';
import { expandSCIMPatchNullValues } from './null-attributes.ts';
import type { SCIMUser } from './scim-user-record.ts';
import { stripSCIMCoreAttributePrefix } from './resource-schema-registry.ts';
import { createSCIMError } from './scim-error.ts';
import { readSCIMUserAttributes } from './user-attributes.ts';
import type { patchSCIMUserBodySchema } from './user-patch-state.ts';
import {
  type SCIMUserPatchState,
  EMAIL_PRIMARY_VALUE_PATH,
  EMAIL_TYPE_VALUE_PATH,
} from './user-patch-state.ts';
import {
  addEmails,
  composeName,
  invalidPatchValue,
  readEmailSet,
  readName,
  readNonEmptyString,
  rejectReadOnlyAttribute,
  replaceAllEmailValues,
  replacePrimaryEmail,
  replaceSelectedEmail,
  setEmails,
  setFormattedName,
  setNamePart,
  unwrapSinglePatchValue,
} from './user-patch-values.ts';
import { isRecord } from './user-patch-state.ts';
import { normalizePatchPath, resolveSCIMUserPatchValueTarget } from './user-patch-paths.ts';
import {
  applyGenericSCIMUserAttributePatch,
  createSCIMUserPatchDocument,
  finalizeSCIMUserPatch,
} from './user-patch-document.ts';

/** Apply ordered User PatchOp operations without mutating persisted state. */
export function applySCIMUserPatch(
  user: SCIMUser,
  operations: z.infer<typeof patchSCIMUserBodySchema>['Operations'],
): SCIMUserPatchState {
  const attributes = readSCIMUserAttributes(user);
  const document = createSCIMUserPatchDocument(user, attributes);
  const state: SCIMUserPatchState = {
    userName: user.userName,
    primaryEmail: user.primaryEmail,
    emails: attributes.emails,
    displayName: user.displayName,
    formattedName: attributes.name.formatted,
    givenName: attributes.name.givenName,
    familyName: attributes.name.familyName,
    middleName: attributes.name.middleName,
    honorificPrefix: attributes.name.honorificPrefix,
    honorificSuffix: attributes.name.honorificSuffix,
    externalId: user.externalId ?? undefined,
    active: user.active,
    attributes,
  };

  function applyAttribute(op: 'add' | 'remove' | 'replace', path: string, value: unknown): void {
    const schemaRelativePath = stripSCIMCoreAttributePrefix('User', path.trim());
    const normalizedPath = normalizePatchPath(path);
    if (
      normalizedPath === 'id' ||
      normalizedPath === 'schemas' ||
      normalizedPath === 'meta' ||
      normalizedPath.startsWith('meta.')
    ) {
      rejectReadOnlyAttribute(path);
    }

    switch (normalizedPath) {
      case 'username':
        if (op === 'remove') rejectReadOnlyAttribute('userName');
        state.userName = readNonEmptyString(value, 'userName');
        return;
      case 'externalid':
        state.externalId = op === 'remove' ? undefined : readNonEmptyString(value, 'externalId');
        return;
      case 'active': {
        if (op === 'remove') {
          state.active = true;
          return;
        }
        const scalar = unwrapSinglePatchValue(value);
        if (typeof scalar !== 'boolean') {
          invalidPatchValue('active must be a boolean');
        }
        state.active = scalar;
        return;
      }
      case 'displayname':
        state.displayName = op === 'remove' ? state.formattedName : readNonEmptyString(value, 'displayName');
        return;
      case 'name': {
        if (op === 'remove') {
          state.givenName = undefined;
          state.familyName = undefined;
          state.middleName = undefined;
          state.honorificPrefix = undefined;
          state.honorificSuffix = undefined;
          setFormattedName(state, state.displayName || state.primaryEmail);
          return;
        }
        const name = readName(value);
        if (name.givenName !== undefined) {
          setNamePart(state, 'givenName', name.givenName);
        }
        if (name.familyName !== undefined) {
          setNamePart(state, 'familyName', name.familyName);
        }
        if (name.middleName !== undefined) {
          setNamePart(state, 'middleName', name.middleName);
        }
        if (name.honorificPrefix !== undefined) {
          setNamePart(state, 'honorificPrefix', name.honorificPrefix);
        }
        if (name.honorificSuffix !== undefined) {
          setNamePart(state, 'honorificSuffix', name.honorificSuffix);
        }
        if (name.formatted !== undefined) {
          setFormattedName(state, name.formatted);
        }
        return;
      }
      case 'name.formatted':
        setFormattedName(
          state,
          op === 'remove'
            ? composeName(state) || state.displayName || state.primaryEmail
            : readNonEmptyString(value, 'name.formatted'),
        );
        return;
      case 'name.givenname':
        setNamePart(
          state,
          'givenName',
          op === 'remove' ? undefined : readNonEmptyString(value, 'name.givenName'),
        );
        return;
      case 'name.familyname':
        setNamePart(
          state,
          'familyName',
          op === 'remove' ? undefined : readNonEmptyString(value, 'name.familyName'),
        );
        return;
      case 'name.middlename':
        setNamePart(
          state,
          'middleName',
          op === 'remove' ? undefined : readNonEmptyString(value, 'name.middleName'),
        );
        return;
      case 'name.honorificprefix':
        setNamePart(
          state,
          'honorificPrefix',
          op === 'remove' ? undefined : readNonEmptyString(value, 'name.honorificPrefix'),
        );
        return;
      case 'name.honorificsuffix':
        setNamePart(
          state,
          'honorificSuffix',
          op === 'remove' ? undefined : readNonEmptyString(value, 'name.honorificSuffix'),
        );
        return;
      case 'emails':
        if (op === 'remove') {
          invalidPatchValue('emails cannot be removed');
        }
        if (op === 'add') {
          addEmails(state, value);
          return;
        }
        setEmails(state, readEmailSet(value, state.userName));
        return;
      case 'emails.value':
        if (op === 'remove') {
          invalidPatchValue('emails.value cannot be removed');
        }
        replaceAllEmailValues(state, value);
        return;
      default: {
        const emailTypeMatch = EMAIL_TYPE_VALUE_PATH.exec(schemaRelativePath);
        if (emailTypeMatch?.[1]) {
          const selectorType = emailTypeMatch[1].trim().toLowerCase();
          if (op === 'remove') {
            const remaining = state.emails.filter((email) => email.type !== selectorType);
            if (remaining.length === state.emails.length) return;
            setEmails(state, remaining);
            return;
          }
          replaceSelectedEmail(state, selectorType, value);
          return;
        }
        if (EMAIL_PRIMARY_VALUE_PATH.test(schemaRelativePath)) {
          if (op === 'remove') {
            invalidPatchValue('emails.value cannot be removed');
          }
          replacePrimaryEmail(state, value);
          return;
        }
        applyGenericSCIMUserAttributePatch(document, op, path, value);
        return;
      }
    }
  }

  for (const operation of expandSCIMPatchNullValues(operations, resolveSCIMUserPatchValueTarget)) {
    const path = operation.path?.trim();
    if (path) {
      applyAttribute(operation.op, path, operation.value);
      continue;
    }
    if (operation.op === 'remove') {
      throw createSCIMError('BAD_REQUEST', {
        detail: 'A remove User PATCH operation requires a path',
        scimType: 'noTarget',
      });
    }
    if (!isRecord(operation.value)) {
      invalidPatchValue('A pathless User PATCH value must be an object');
    }
    for (const [attribute, value] of Object.entries(operation.value)) {
      applyAttribute(operation.op, attribute, value);
    }
  }

  return finalizeSCIMUserPatch(state, document);
}
