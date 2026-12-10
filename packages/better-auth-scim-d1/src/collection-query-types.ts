// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/collection-query.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import * as z from 'zod';

/** Maximum number of resources returned by one classic SCIM page. */
export const SCIM_MAX_PAGE_SIZE = 100;

export interface SCIMClassicPagination {
  /** One-based index of the first requested resource. */
  startIndex: number;
  /** Zero-based database offset derived from `startIndex`. */
  offset: number;
  /** Requested page size after applying the server maximum. */
  count: number;
}

export type SCIMAttributeProjection =
  | { mode: 'default' }
  | { mode: 'include'; attributes: ReadonlySet<string> }
  | { mode: 'exclude'; excludedAttributes: ReadonlySet<string> };

export type SCIMCollectionQueryInput = {
  filter?: string;
  startIndex?: number | string;
  count?: number | string;
  attributes?: string | readonly string[];
  excludedAttributes?: string | readonly string[];
};

/** HTTP query shape shared by resource-returning SCIM endpoints. */
export const scimAttributeProjectionQuerySchema = z.object({
  attributes: z.union([z.string(), z.array(z.string())]).optional(),
  excludedAttributes: z.union([z.string(), z.array(z.string())]).optional(),
});

/** HTTP query shape shared by the User and Group collection endpoints. */
export const scimCollectionQuerySchema = scimAttributeProjectionQuerySchema.extend({
  filter: z.string().optional(),
  startIndex: z.union([z.string(), z.number()]).optional(),
  count: z.union([z.string(), z.number()]).optional(),
});

export type SCIMCollectionQueryError =
  | {
      code: 'invalid-start-index';
      parameter: 'startIndex';
      scimType: 'invalidValue';
      detail: string;
    }
  | {
      code: 'invalid-count';
      parameter: 'count';
      scimType: 'invalidValue';
      detail: string;
    }
  | {
      code: 'invalid-filter-syntax';
      parameter: 'filter';
      scimType: 'invalidFilter';
      detail: string;
    }
  | {
      code: 'unsupported-filter-operator';
      parameter: 'filter';
      scimType: 'invalidFilter';
      detail: string;
    }
  | {
      code: 'unsupported-filter-attribute';
      parameter: 'filter';
      scimType: 'invalidFilter';
      detail: string;
    }
  | {
      code: 'invalid-filter-value';
      parameter: 'filter';
      scimType: 'invalidFilter';
      detail: string;
    }
  | {
      code: 'invalid-attribute-list';
      parameter: 'attributes' | 'excludedAttributes';
      scimType: 'invalidValue';
      detail: string;
    }
  | {
      code: 'conflicting-attribute-projection';
      parameter: 'attributes';
      scimType: 'invalidValue';
      detail: string;
    };

export type SCIMQueryParseResult<Value> =
  | { ok: true; value: Value }
  | { ok: false; error: SCIMCollectionQueryError };
