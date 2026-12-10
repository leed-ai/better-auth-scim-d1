// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/collection-query.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type {
  SCIMAttributeProjection,
  SCIMClassicPagination,
  SCIMCollectionQueryInput,
  SCIMQueryParseResult,
} from './collection-query-types.ts';
import { SCIM_MAX_PAGE_SIZE } from './collection-query-types.ts';
import { resolveSCIMResponseAttributePath, type SCIMResourceType } from './resource-schema-registry.ts';
import { parseSCIMFilter, type SCIMFilter } from './scim-filter.ts';

/** A parsed collection request: an optional filter, a page, and the attributes to return. */
export interface SCIMCollectionQuery {
  filter: SCIMFilter | undefined;
  pagination: SCIMClassicPagination;
  projection: SCIMAttributeProjection;
}

function parseInteger(
  input: number | string | undefined,
  parameter: 'startIndex' | 'count',
): SCIMQueryParseResult<number | undefined> {
  if (input === undefined) return { ok: true, value: undefined };

  const parsed =
    typeof input === 'number' ? input : /^-?\d+$/.test(input.trim()) ? Number(input.trim()) : Number.NaN;

  if (!Number.isSafeInteger(parsed)) {
    return {
      ok: false,
      error:
        parameter === 'startIndex'
          ? {
              code: 'invalid-start-index',
              parameter,
              scimType: 'invalidValue',
              detail: 'startIndex must be an integer',
            }
          : {
              code: 'invalid-count',
              parameter,
              scimType: 'invalidValue',
              detail: 'count must be an integer',
            },
    };
  }

  return { ok: true, value: parsed };
}

/** Parse and normalize RFC 7644 classic pagination parameters. */
function parseSCIMClassicPagination(input: {
  startIndex?: number | string;
  count?: number | string;
}): SCIMQueryParseResult<SCIMClassicPagination> {
  const parsedStartIndex = parseInteger(input.startIndex, 'startIndex');
  if (!parsedStartIndex.ok) return parsedStartIndex;

  const parsedCount = parseInteger(input.count, 'count');
  if (!parsedCount.ok) return parsedCount;

  const startIndex = Math.max(parsedStartIndex.value ?? 1, 1);
  const count = Math.min(Math.max(parsedCount.value ?? SCIM_MAX_PAGE_SIZE, 0), SCIM_MAX_PAGE_SIZE);

  return {
    ok: true,
    value: {
      startIndex,
      offset: startIndex - 1,
      count,
    },
  };
}

function normalizeAttributeList(
  resourceType: SCIMResourceType,
  input: string | readonly string[] | undefined,
  parameter: 'attributes' | 'excludedAttributes',
): SCIMQueryParseResult<ReadonlySet<string> | undefined> {
  if (input === undefined) return { ok: true, value: undefined };
  const values = typeof input === 'string' ? [input] : input;
  if (values.length === 0) return { ok: true, value: undefined };

  const attributes = new Set<string>();
  for (const value of values) {
    if (value.trim() === '') continue;
    for (const part of value.split(',')) {
      const attribute = part.trim();
      if (!attribute || !/^\S+$/.test(attribute)) {
        return {
          ok: false,
          error: {
            code: 'invalid-attribute-list',
            parameter,
            scimType: 'invalidValue',
            detail: `${parameter} must be a comma-separated list of attribute paths`,
          },
        };
      }
      const normalizedAttribute = resolveSCIMResponseAttributePath(resourceType, attribute);
      attributes.add(normalizedAttribute.toLowerCase());
    }
  }

  return attributes.size > 0 ? { ok: true, value: attributes } : { ok: true, value: undefined };
}

/** Parse mutually exclusive response attribute projection parameters. */
export function parseSCIMAttributeProjection(
  resourceType: SCIMResourceType,
  input: {
    attributes?: string | readonly string[];
    excludedAttributes?: string | readonly string[];
  },
): SCIMQueryParseResult<SCIMAttributeProjection> {
  const attributes = normalizeAttributeList(resourceType, input.attributes, 'attributes');
  if (!attributes.ok) return attributes;

  const excludedAttributes = normalizeAttributeList(
    resourceType,
    input.excludedAttributes,
    'excludedAttributes',
  );
  if (!excludedAttributes.ok) return excludedAttributes;

  if (attributes.value && excludedAttributes.value) {
    return {
      ok: false,
      error: {
        code: 'conflicting-attribute-projection',
        parameter: 'attributes',
        scimType: 'invalidValue',
        detail: 'attributes and excludedAttributes cannot be used together',
      },
    };
  }

  if (attributes.value) {
    return {
      ok: true,
      value: { mode: 'include', attributes: attributes.value },
    };
  }
  if (excludedAttributes.value) {
    return {
      ok: true,
      value: {
        mode: 'exclude',
        excludedAttributes: excludedAttributes.value,
      },
    };
  }
  return { ok: true, value: { mode: 'default' } };
}

/** Parse endpoint input into a resource-specific collection query. */
export function parseSCIMCollectionQuery(
  resourceType: SCIMResourceType,
  input: SCIMCollectionQueryInput,
): SCIMQueryParseResult<SCIMCollectionQuery> {
  const pagination = parseSCIMClassicPagination(input);
  if (!pagination.ok) return pagination;

  const filter = parseSCIMFilter(resourceType, input.filter);
  if (!filter.ok) return filter;

  const projection = parseSCIMAttributeProjection(resourceType, input);
  if (!projection.ok) return projection;

  return {
    ok: true,
    value: {
      filter: filter.value,
      pagination: pagination.value,
      projection: projection.value,
    },
  };
}
