// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-patch.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMUser } from './scim-user-record.ts';
import { createSCIMError } from './scim-error.ts';
import { createCanonicalSCIMUserProfile } from './user-profile.ts';
import type { SCIMCanonicalUserAttributes } from './user-schemas.ts';
import { APIUserSchema } from './user-schemas.ts';
import { SCIM_ENTERPRISE_USER_SCHEMA } from './user-schema-values.ts';
import type { SCIMUserPatchState } from './user-patch-state.ts';
import { invalidPatchValue } from './user-patch-values.ts';
import { isRecord } from './user-patch-state.ts';
import {
  clonePatchValue,
  getSCIMPatchContainer,
  resolveMutableSCIMUserPatchPath,
} from './user-patch-paths.ts';
import {
  applySCIMMultiValuePatch,
  mergeEnterprisePatchObject,
  mergePatchObject,
  removeEmptyEnterpriseExtension,
  setEnterpriseSchemaDeclaration,
} from './user-patch-multi-value.ts';
import { normalizeManagerPatchValue } from './user-patch-multi-value.ts';
import { clonePatchRecord } from './user-patch-paths.ts';

export function applyGenericSCIMUserAttributePatch(
  document: Record<string, unknown>,
  op: 'add' | 'remove' | 'replace',
  path: string,
  value: unknown,
): void {
  const resolved = resolveMutableSCIMUserPatchPath(path);
  if ('enterpriseRoot' in resolved) {
    if (op === 'remove') {
      delete document[SCIM_ENTERPRISE_USER_SCHEMA];
      setEnterpriseSchemaDeclaration(document, false);
      return;
    }
    document[SCIM_ENTERPRISE_USER_SCHEMA] = mergeEnterprisePatchObject(
      document[SCIM_ENTERPRISE_USER_SCHEMA],
      value,
      SCIM_ENTERPRISE_USER_SCHEMA,
    );
    setEnterpriseSchemaDeclaration(document, true);
    return;
  }
  if (!resolved.enterprise && (resolved.attributeName === 'emails' || resolved.attributeName === 'name')) {
    throw createSCIMError('BAD_REQUEST', {
      detail: `User PATCH path ${path} is not supported`,
      scimType: 'invalidPath',
    });
  }

  const container = getSCIMPatchContainer(document, resolved.enterprise, op !== 'remove');
  if (!container) return;
  if (resolved.enterprise && op !== 'remove') {
    setEnterpriseSchemaDeclaration(document, true);
  }

  if (resolved.attribute.multiValued) {
    applySCIMMultiValuePatch(container, resolved, op, value, path);
    removeEmptyEnterpriseExtension(document);
    return;
  }

  if (resolved.subAttributeName) {
    const current = container[resolved.attributeName];
    if (!isRecord(current)) {
      if (op === 'remove') return;
      container[resolved.attributeName] = {
        [resolved.subAttributeName]: clonePatchValue(value),
      };
      return;
    }
    if (op === 'remove') {
      delete current[resolved.subAttributeName];
      if (Object.keys(current).length === 0) {
        delete container[resolved.attributeName];
      }
    } else {
      current[resolved.subAttributeName] = clonePatchValue(value);
    }
    removeEmptyEnterpriseExtension(document);
    return;
  }

  if (op === 'remove') {
    delete container[resolved.attributeName];
    removeEmptyEnterpriseExtension(document);
    return;
  }
  if (resolved.enterprise && resolved.attributeName === 'manager' && resolved.attribute.type === 'complex') {
    // Microsoft Entra clears manager with a replace to "" instead of a remove op.
    if (value === '') {
      delete container[resolved.attributeName];
      removeEmptyEnterpriseExtension(document);
      return;
    }
    const currentManager = container[resolved.attributeName];
    container[resolved.attributeName] = {
      ...(isRecord(currentManager) ? currentManager : {}),
      ...normalizeManagerPatchValue(value),
    };
    return;
  }
  container[resolved.attributeName] =
    resolved.attribute.type === 'complex' && isRecord(value)
      ? mergePatchObject(container[resolved.attributeName], value, resolved.attributeName)
      : clonePatchValue(value);
}

export function createSCIMUserPatchDocument(
  user: SCIMUser,
  attributes: SCIMCanonicalUserAttributes,
): Record<string, unknown> {
  const { enterprise, ...coreAttributes } = attributes;
  return {
    ...clonePatchRecord(coreAttributes),
    userName: user.userName,
    ...(user.externalId === null ? {} : { externalId: user.externalId }),
    displayName: user.displayName,
    active: user.active,
    ...(enterprise
      ? {
          [SCIM_ENTERPRISE_USER_SCHEMA]: clonePatchValue(enterprise),
        }
      : {}),
  };
}

export function finalizeSCIMUserPatch(
  state: SCIMUserPatchState,
  document: Record<string, unknown>,
): SCIMUserPatchState {
  document.userName = state.userName;
  document.externalId = state.externalId;
  document.displayName = state.displayName;
  document.active = state.active;
  document.name = {
    formatted: state.formattedName,
    ...(state.givenName ? { givenName: state.givenName } : {}),
    ...(state.familyName ? { familyName: state.familyName } : {}),
    ...(state.middleName ? { middleName: state.middleName } : {}),
    ...(state.honorificPrefix ? { honorificPrefix: state.honorificPrefix } : {}),
    ...(state.honorificSuffix ? { honorificSuffix: state.honorificSuffix } : {}),
  };
  document.emails = clonePatchValue(state.emails);

  const parsed = APIUserSchema.safeParse(document);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return invalidPatchValue(
      issue ? `${issue.path.join('.') || 'User'}: ${issue.message}` : 'The patched User resource is invalid',
    );
  }
  const profile = createCanonicalSCIMUserProfile(parsed.data);
  return {
    userName: profile.userName,
    primaryEmail: profile.primaryEmail,
    emails: profile.emails,
    displayName: profile.displayName,
    formattedName: profile.formattedName,
    givenName: profile.name.givenName,
    familyName: profile.name.familyName,
    middleName: profile.name.middleName,
    honorificPrefix: profile.name.honorificPrefix,
    honorificSuffix: profile.name.honorificSuffix,
    externalId: parsed.data.externalId,
    active: parsed.data.active !== false,
    attributes: profile.attributes,
  };
}
