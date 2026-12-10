// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-patch.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { canonicalizeSCIMAttributeNames, canonicalizeSCIMResourceAttributeNames } from './attribute-names.ts';
import type { SCIMPatchValueTarget } from './null-attributes.ts';
import { resolveSCIMCanonicalAttributePath } from './resource-schema-registry.ts';
import { createSCIMError } from './scim-error.ts';
import { SCIM_ENTERPRISE_USER_SCHEMA } from './user-schema-values.ts';
import { SCIMEnterpriseUserResourceSchema, SCIMUserResourceSchema } from './user-schema-discovery.ts';
import { isRecord } from './user-patch-state.ts';
import { rejectReadOnlyAttribute } from './user-patch-values.ts';

export function normalizePatchPath(path: string): string {
  return resolveSCIMCanonicalAttributePath('User', path.trim()).toLowerCase();
}

export interface SCIMPatchAttributeDescriptor {
  name: string;
  type: string;
  multiValued: boolean;
  mutability?: string;
  subAttributes?: readonly SCIMPatchAttributeDescriptor[];
}

export interface ResolvedSCIMPatchPath {
  attribute: SCIMPatchAttributeDescriptor;
  attributeName: string;
  enterprise: boolean;
  selectorType?: string;
  selectorPrimary?: boolean;
  subAttribute?: SCIMPatchAttributeDescriptor;
  subAttributeName?: string;
}

export const SCIM_VALUE_PATH =
  /^([A-Za-z$][\w$-]*)\s*\[\s*type\s+eq\s+"([^"]+)"\s*\](?:\s*\.\s*([A-Za-z$][\w$-]*))?$/i;
/** Matches Microsoft Entra's `attr[primary eq true]` and `attr[primary eq "true"]` filters. */
export const SCIM_PRIMARY_VALUE_PATH =
  /^([A-Za-z$][\w$-]*)\s*\[\s*primary\s+eq\s+"?(true|false)"?\s*\](?:\s*\.\s*([A-Za-z$][\w$-]*))?$/i;

export function clonePatchValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clonePatchValue);
  if (!isRecord(value)) return value;
  return clonePatchRecord(value);
}

export function clonePatchRecord(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clonePatchValue(item)]));
}

export function findPatchAttribute(
  attributes: readonly SCIMPatchAttributeDescriptor[],
  name: string,
): SCIMPatchAttributeDescriptor | undefined {
  return attributes.find((attribute) => attribute.name.toLowerCase() === name.toLowerCase());
}

export function resolveSCIMUserPatchPath(path: string): ResolvedSCIMPatchPath | { enterpriseRoot: true } {
  const canonicalPath = resolveSCIMCanonicalAttributePath('User', path.trim());
  const enterprisePrefix = 'enterprise.';
  const enterprise =
    canonicalPath.toLowerCase() === 'enterprise' || canonicalPath.toLowerCase().startsWith(enterprisePrefix);
  if (canonicalPath.toLowerCase() === 'enterprise') {
    return { enterpriseRoot: true };
  }
  const relativePath = enterprise ? canonicalPath.slice(enterprisePrefix.length) : canonicalPath;
  const schemaAttributes = enterprise
    ? SCIMEnterpriseUserResourceSchema.attributes
    : SCIMUserResourceSchema.attributes;
  // Every schema attribute, sub-attributes included, declares type and multiValued.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const attributes = schemaAttributes as readonly SCIMPatchAttributeDescriptor[];
  const valuePathMatch = SCIM_VALUE_PATH.exec(relativePath);
  const primaryValuePathMatch = valuePathMatch ? null : SCIM_PRIMARY_VALUE_PATH.exec(relativePath);
  const filterMatch = valuePathMatch ?? primaryValuePathMatch;
  const pathSegments = relativePath.split('.');
  const [attributePath, subAttributePath] = filterMatch ? [filterMatch[1], filterMatch[3]] : pathSegments;
  if (
    !attributePath ||
    (!filterMatch && (pathSegments.length > 2 || pathSegments.some((segment) => segment.length === 0)))
  ) {
    throw createSCIMError('BAD_REQUEST', {
      detail: `User PATCH path ${path} is not supported`,
      scimType: 'invalidPath',
    });
  }
  const attribute = findPatchAttribute(attributes, attributePath);
  if (!attribute) {
    throw createSCIMError('BAD_REQUEST', {
      detail: `User PATCH path ${path} is not supported`,
      scimType: 'invalidPath',
    });
  }

  const subAttribute = subAttributePath
    ? findPatchAttribute(attribute.subAttributes ?? [], subAttributePath)
    : undefined;
  if (subAttributePath && !subAttribute) {
    throw createSCIMError('BAD_REQUEST', {
      detail: `User PATCH path ${path} is not supported`,
      scimType: 'invalidPath',
    });
  }
  if (filterMatch && !attribute.multiValued) {
    throw createSCIMError('BAD_REQUEST', {
      detail: `User PATCH path ${path} is not a multi-valued attribute`,
      scimType: 'invalidPath',
    });
  }

  return {
    attribute,
    attributeName: attribute.name,
    enterprise,
    ...(valuePathMatch?.[2] ? { selectorType: valuePathMatch[2].trim().toLowerCase() } : {}),
    ...(primaryValuePathMatch ? { selectorPrimary: primaryValuePathMatch[2]?.toLowerCase() === 'true' } : {}),
    ...(subAttribute
      ? {
          subAttribute,
          subAttributeName: subAttribute.name,
        }
      : {}),
  };
}

export function resolveMutableSCIMUserPatchPath(
  path: string,
): ResolvedSCIMPatchPath | { enterpriseRoot: true } {
  const resolved = resolveSCIMUserPatchPath(path);
  if (
    !('enterpriseRoot' in resolved) &&
    (resolved.attribute.mutability === 'readOnly' || resolved.subAttribute?.mutability === 'readOnly')
  ) {
    rejectReadOnlyAttribute(path);
  }
  return resolved;
}

export function resolveSCIMUserPatchValueTarget(path: string): SCIMPatchValueTarget {
  if (normalizePatchPath(path) === 'active') return { kind: 'notNullable' };
  let resolved: ReturnType<typeof resolveSCIMUserPatchPath>;
  try {
    resolved = resolveSCIMUserPatchPath(path);
  } catch {
    // Unsupported paths keep their original operation, which reports the error.
    return { kind: 'value' };
  }
  if ('enterpriseRoot' in resolved) {
    // The URN joins its attributes with ":", and the `enterprise` alias with ".".
    const separator = path.trim().toLowerCase() === 'enterprise' ? '.' : ':';
    return {
      kind: 'merge',
      subPath: (attribute) => `${path}${separator}${attribute}`,
    };
  }
  if (resolved.attribute.mutability === 'readOnly' || resolved.subAttribute?.mutability === 'readOnly') {
    return { kind: 'readOnly' };
  }
  const selectsEntries = resolved.selectorType !== undefined || resolved.selectorPrimary !== undefined;
  // Selected entries handle their own null keys, because a merged value can change what the selector matches.
  if (resolved.subAttribute || resolved.attribute.type !== 'complex' || selectsEntries) {
    return { kind: 'value' };
  }
  if (resolved.attribute.multiValued) return { kind: 'entries' };
  return { kind: 'merge', subPath: (attribute) => `${path}.${attribute}` };
}

/**
 * Rewrite a User PATCH value's attribute keys to the names its target
 * declares. Pathless keys may be aliases or qualified paths, such as
 * `manager` or `name.givenName`, so each entry resolves through its own path.
 */
export function canonicalizeSCIMUserPatchValue(path: string | undefined, value: unknown): unknown {
  if (path) return canonicalizeSCIMUserPatchPathValue(path, value);
  const resource = canonicalizeSCIMResourceAttributeNames('User', value);
  if (!isRecord(resource)) return resource;
  const entries = Object.entries(resource).map(([key, entry]): [string, unknown] => [
    key,
    canonicalizeSCIMUserPatchPathValue(key, entry),
  ]);
  return entries.every(([key, entry]) => entry === resource[key]) ? resource : Object.fromEntries(entries);
}

export function canonicalizeSCIMUserPatchPathValue(path: string, value: unknown): unknown {
  let resolved: ReturnType<typeof resolveSCIMUserPatchPath>;
  try {
    resolved = resolveSCIMUserPatchPath(path);
  } catch {
    return value;
  }
  if ('enterpriseRoot' in resolved) {
    return canonicalizeSCIMAttributeNames(value, SCIMEnterpriseUserResourceSchema.attributes);
  }
  const subAttributes = resolved.subAttribute
    ? resolved.subAttribute.subAttributes
    : resolved.attribute.subAttributes;
  return subAttributes ? canonicalizeSCIMAttributeNames(value, subAttributes) : value;
}

export function getSCIMPatchContainer(
  document: Record<string, unknown>,
  enterprise: boolean,
  create: boolean,
): Record<string, unknown> | undefined {
  if (!enterprise) return document;
  const current = document[SCIM_ENTERPRISE_USER_SCHEMA];
  if (isRecord(current)) return current;
  if (!create) return undefined;
  const extension: Record<string, unknown> = {};
  document[SCIM_ENTERPRISE_USER_SCHEMA] = extension;
  return extension;
}
