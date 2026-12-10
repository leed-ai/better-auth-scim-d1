// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-patch.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { createSCIMError } from './scim-error.ts';
import { SCIM_ENTERPRISE_USER_SCHEMA, SCIMEnterpriseUserInputSchema } from './user-schema-values.ts';
import { SCIMEnterpriseUserResourceSchema } from './user-schema-discovery.ts';
import { invalidPatchValue } from './user-patch-values.ts';
import { isRecord } from './user-patch-state.ts';
import {
  type ResolvedSCIMPatchPath,
  clonePatchRecord,
  clonePatchValue,
  findPatchAttribute,
} from './user-patch-paths.ts';

export function setEnterpriseSchemaDeclaration(document: Record<string, unknown>, declared: boolean): void {
  const schemas = Array.isArray(document.schemas)
    ? document.schemas.filter((schema): schema is string => typeof schema === 'string')
    : [];
  const withoutEnterprise = schemas.filter((schema) => schema !== SCIM_ENTERPRISE_USER_SCHEMA);
  document.schemas = declared ? [...withoutEnterprise, SCIM_ENTERPRISE_USER_SCHEMA] : withoutEnterprise;
}

export function removeEmptyEnterpriseExtension(document: Record<string, unknown>): void {
  const extension = document[SCIM_ENTERPRISE_USER_SCHEMA];
  if (!isRecord(extension) || Object.keys(extension).length > 0) return;
  delete document[SCIM_ENTERPRISE_USER_SCHEMA];
  setEnterpriseSchemaDeclaration(document, false);
}

export function mergePatchObject(
  current: unknown,
  value: unknown,
  attribute: string,
): Record<string, unknown> {
  if (!isRecord(value)) {
    return invalidPatchValue(`${attribute} must be an object`);
  }
  return {
    ...(isRecord(current) ? current : {}),
    ...clonePatchRecord(value),
  };
}

export function parseEnterprisePatchObject(value: unknown, attribute: string): Record<string, unknown> {
  if (!isRecord(value)) {
    return invalidPatchValue(`${attribute} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!findPatchAttribute(SCIMEnterpriseUserResourceSchema.attributes, key)) {
      throw createSCIMError('BAD_REQUEST', {
        detail: `User PATCH path ${SCIM_ENTERPRISE_USER_SCHEMA}:${key} is not supported`,
        scimType: 'invalidPath',
      });
    }
  }
  const parsed = SCIMEnterpriseUserInputSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return invalidPatchValue(
      issue ? `${attribute}.${issue.path.join('.')}: ${issue.message}` : `${attribute} is invalid`,
    );
  }
  return clonePatchRecord(parsed.data);
}

/**
 * Drops a `schemas` member that declares only the Enterprise User extension itself from a value
 * that patches the whole extension, as clients that serialize the extension as its own resource send.
 */
function withoutOwnSchemaDeclaration(value: unknown): unknown {
  if (!isRecord(value) || !('schemas' in value)) return value;
  const { schemas, ...rest } = value;
  const ownOnly =
    Array.isArray(schemas) &&
    schemas.every(
      (schema) =>
        typeof schema === 'string' && schema.toLowerCase() === SCIM_ENTERPRISE_USER_SCHEMA.toLowerCase(),
    );
  return ownOnly ? rest : value;
}

export function mergeEnterprisePatchObject(
  current: unknown,
  value: unknown,
  attribute: string,
): Record<string, unknown> {
  const currentEnterprise = isRecord(current) ? current : {};
  const patch = parseEnterprisePatchObject(withoutOwnSchemaDeclaration(value), attribute);
  const currentManager = currentEnterprise.manager;
  const patchManager = patch.manager;
  return {
    ...currentEnterprise,
    ...patch,
    ...(isRecord(patchManager)
      ? {
          manager: {
            ...(isRecord(currentManager) ? currentManager : {}),
            ...patchManager,
          },
        }
      : {}),
  };
}

export function normalizeManagerPatchValue(value: unknown): Record<string, unknown> {
  const manager = parseEnterprisePatchObject(
    { manager: value },
    `${SCIM_ENTERPRISE_USER_SCHEMA}:manager`,
  ).manager;
  return isRecord(manager) ? manager : invalidPatchValue('manager must contain value or $ref');
}

/** A null key in a value merged into a selected entry removes that sub-attribute. */
export function withoutNullAttributes(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null));
}

export function normalizeMultiValueAdditions(value: unknown): unknown[] {
  return (Array.isArray(value) ? value : [value]).map(clonePatchValue);
}

export function valueSetsPrimary(value: unknown): boolean {
  return Array.isArray(value) ? value.some(valueSetsPrimary) : isRecord(value) && value.primary === true;
}

export function enforceSinglePatchedPrimary(
  values: unknown[],
  preferredIndex: number | undefined,
): unknown[] {
  if (preferredIndex === undefined) return values;
  return values.map((item, index) =>
    isRecord(item) && item.primary === true && index !== preferredIndex ? { ...item, primary: false } : item,
  );
}

export function matchesSCIMType(value: unknown, selectorType: string): boolean {
  return (
    isRecord(value) && typeof value.type === 'string' && value.type.trim().toLowerCase() === selectorType
  );
}

export function matchesSCIMPrimary(value: unknown, selectorPrimary: boolean): boolean {
  return isRecord(value) && value.primary === selectorPrimary;
}

export function applySCIMMultiValuePatch(
  container: Record<string, unknown>,
  resolved: ResolvedSCIMPatchPath,
  op: 'add' | 'remove' | 'replace',
  value: unknown,
  path: string,
): void {
  const current = container[resolved.attributeName];
  const currentValues = Array.isArray(current) ? current.map(clonePatchValue) : [];

  if (!resolved.selectorType && resolved.selectorPrimary === undefined && !resolved.subAttributeName) {
    if (op === 'remove') {
      delete container[resolved.attributeName];
      return;
    }
    const additions = normalizeMultiValueAdditions(value);
    const nextValues = op === 'add' ? [...currentValues, ...additions] : additions;
    const firstAddedPrimary = additions.findIndex((item) => isRecord(item) && item.primary === true);
    const preferredPrimary =
      firstAddedPrimary < 0 ? undefined : (op === 'add' ? currentValues.length : 0) + firstAddedPrimary;
    container[resolved.attributeName] = enforceSinglePatchedPrimary(nextValues, preferredPrimary);
    return;
  }

  const matches = currentValues.map((item) => {
    if (resolved.selectorPrimary !== undefined) {
      return matchesSCIMPrimary(item, resolved.selectorPrimary);
    }
    return resolved.selectorType ? matchesSCIMType(item, resolved.selectorType) : true;
  });
  const hasTarget = matches.some(Boolean);
  // A selector miss creates the value instead of returning RFC 7644 noTarget: Entra replaces values that do not exist yet, and rejecting would void the whole PATCH.
  if (!hasTarget) {
    if (op === 'remove') return;
    if (!resolved.subAttributeName) {
      const additions = normalizeMultiValueAdditions(value).flatMap((item) => {
        if (!isRecord(item)) return [item];
        const assigned = withoutNullAttributes(item);
        // Clearing fields of an entry that does not exist is a no-op, like a remove.
        const clearsOnly = Object.keys(assigned).length === 0 && Object.keys(item).length > 0;
        if (clearsOnly) return [];
        return [
          {
            ...assigned,
            ...(resolved.selectorType ? { type: resolved.selectorType } : {}),
            ...(resolved.selectorPrimary === undefined ? {} : { primary: resolved.selectorPrimary }),
          },
        ];
      });
      if (additions.length === 0) return;
      const nextValues = [...currentValues, ...additions];
      const firstAddedPrimary = additions.findIndex((item) => isRecord(item) && item.primary === true);
      container[resolved.attributeName] = enforceSinglePatchedPrimary(
        nextValues,
        firstAddedPrimary < 0 ? undefined : currentValues.length + firstAddedPrimary,
      );
      return;
    }
    const nextValues = [
      ...currentValues,
      {
        ...(resolved.selectorType ? { type: resolved.selectorType } : {}),
        ...(resolved.selectorPrimary === undefined ? {} : { primary: resolved.selectorPrimary }),
        [resolved.subAttributeName]: clonePatchValue(value),
      },
    ];
    container[resolved.attributeName] = enforceSinglePatchedPrimary(
      nextValues,
      resolved.subAttributeName.toLowerCase() === 'primary' && value === true
        ? nextValues.length - 1
        : undefined,
    );
    return;
  }

  if (!resolved.subAttributeName) {
    if (op === 'remove') {
      const remainingValues = currentValues.filter((_, index) => !matches[index]);
      if (remainingValues.length === 0) {
        delete container[resolved.attributeName];
      } else {
        container[resolved.attributeName] = remainingValues;
      }
      return;
    }
    const replacements = normalizeMultiValueAdditions(value);
    if (replacements.length !== 1 || !isRecord(replacements[0])) {
      invalidPatchValue(`User PATCH path ${path} requires one complex value`);
    }
    const replacement = replacements[0];
    const nextValues = currentValues.map((item, index) => {
      if (!matches[index]) return item;
      if (!isRecord(item)) {
        return invalidPatchValue(`${resolved.attributeName} must contain objects`);
      }
      return withoutNullAttributes({ ...item, ...replacement });
    });
    const firstReplacedIndex = matches.findIndex(Boolean);
    container[resolved.attributeName] = enforceSinglePatchedPrimary(
      nextValues,
      replacement.primary === true && firstReplacedIndex >= 0 ? firstReplacedIndex : undefined,
    );
    return;
  }

  const subAttributeName = resolved.subAttributeName;
  const nextValues = currentValues.map((item, index) => {
    if (!matches[index]) return item;
    if (!isRecord(item)) {
      return invalidPatchValue(`${resolved.attributeName} must contain objects`);
    }
    if (op === 'remove') {
      const remaining = { ...item };
      delete remaining[subAttributeName];
      return remaining;
    }
    return {
      ...item,
      [subAttributeName]: clonePatchValue(value),
    };
  });
  const selectedIndex = matches.findIndex(Boolean);
  container[resolved.attributeName] = enforceSinglePatchedPrimary(
    nextValues,
    subAttributeName.toLowerCase() === 'primary' && value === true && selectedIndex >= 0
      ? selectedIndex
      : valueSetsPrimary(value)
        ? selectedIndex
        : undefined,
  );
}
