// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { HIDE_METADATA } from '@better-auth/core/api';
import { createAuthEndpoint } from 'better-auth/api';

import { scimAttributeProjectionQuerySchema, scimCollectionQuerySchema } from './collection-query-types.ts';
import { parseSCIMCollectionQuery } from './collection-query.ts';
import type { SCIMConnectionMiddleware } from './connection-authentication.ts';
import { projectSCIMResourceAttributes } from './resource-attribute-projection.ts';
import { SCIM_RESOURCE_SCHEMA_REGISTRY } from './resource-schema-registry.ts';
import { compileSCIMFilter } from './scim-filter-sql.ts';
import { createSCIMError, SCIMErrorOpenAPISchemas } from './scim-error.ts';
import {
  createSCIMOpenAPIContent,
  defineSCIMEndpointMetadata,
  SCIM_REQUEST_MEDIA_TYPES,
} from './scim-metadata.ts';
import type { SCIMRuntime } from './scim-runtime.ts';
import { type SCIMUserRow, toSCIMUser } from './scim-user-record.ts';
import { assertUserConnectionDomainStable, findSCIMUser } from './scim-user-store.ts';
import { quoteIdentifier as q } from './tables.ts';
import {
  createUserResource,
  requireUserAttributeProjection,
  SCIM_USER_FILTER_COLUMNS,
  userNotFound,
} from './user-resource.ts';

const { openAPISchema: OpenAPIUserResourceSchema } = SCIM_RESOURCE_SCHEMA_REGISTRY.User;
const SCIM_LIST_RESPONSE_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';

/** The SCIM User endpoints that read: GET one, and GET the filtered, paginated collection. */
export function createUserReadEndpoints(runtime: SCIMRuntime, middleware: SCIMConnectionMiddleware) {
  const { store } = runtime;
  return {
    getSCIMUser: createAuthEndpoint(
      '/scim/v2/Users/:userId',
      {
        method: 'GET',
        query: scimAttributeProjectionQuerySchema.optional(),
        metadata: defineSCIMEndpointMetadata({
          ...HIDE_METADATA,
          allowedMediaTypes: SCIM_REQUEST_MEDIA_TYPES,
          openapi: {
            summary: 'Get SCIM User',
            responses: {
              '200': {
                description: 'SCIM User resource',
                content: createSCIMOpenAPIContent(OpenAPIUserResourceSchema),
              },
              ...SCIMErrorOpenAPISchemas,
            },
          },
        }),
        use: [middleware],
      },
      async (ctx) => {
        const scimUser =
          (await findSCIMUser(store, ctx.context.scimConnection, ctx.params.userId)) ?? userNotFound();
        const projection = requireUserAttributeProjection(ctx.query ?? {});
        return ctx.json(
          projectSCIMResourceAttributes(createUserResource(ctx.context.baseURL, scimUser), projection),
        );
      },
    ),
    listSCIMUsers: createAuthEndpoint(
      '/scim/v2/Users',
      {
        method: 'GET',
        query: scimCollectionQuerySchema.optional(),
        metadata: defineSCIMEndpointMetadata({
          ...HIDE_METADATA,
          allowedMediaTypes: SCIM_REQUEST_MEDIA_TYPES,
          openapi: {
            summary: 'List SCIM Users',
            responses: {
              '200': {
                description: 'SCIM User list',
                content: createSCIMOpenAPIContent({
                  type: 'object',
                  properties: {
                    totalResults: { type: 'number' },
                    itemsPerPage: { type: 'number' },
                    startIndex: { type: 'number' },
                    Resources: { type: 'array', items: OpenAPIUserResourceSchema },
                  },
                }),
              },
              ...SCIMErrorOpenAPISchemas,
            },
          },
        }),
        use: [middleware],
      },
      async (ctx) => {
        const connection = ctx.context.scimConnection;
        await assertUserConnectionDomainStable(store, connection);
        const parsed = parseSCIMCollectionQuery('User', ctx.query ?? {});
        if (!parsed.ok) {
          throw createSCIMError('BAD_REQUEST', {
            detail: parsed.error.detail,
            scimType: parsed.error.scimType,
          });
        }
        const { filter, pagination, projection } = parsed.value;
        const compiled = filter
          ? compileSCIMFilter(filter, SCIM_USER_FILTER_COLUMNS)
          : { sql: '1', params: [] };
        const table = q(store.tables.user);
        const where = `connection_id = ? AND (${compiled.sql})`;
        const params = [connection.id, ...compiled.params];
        const [counted, page] = await store.database.batch<Record<string, unknown>>([
          store.database.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`).bind(...params),
          store.database
            .prepare(`SELECT * FROM ${table} WHERE ${where} ORDER BY order_key LIMIT ? OFFSET ?`)
            .bind(...params, pagination.count, pagination.offset),
        ]);
        const total = Number(counted?.results[0]?.['total'] ?? 0);
        // The page's rows are rows of the User table, selected whole above.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const rows = (pagination.count === 0 ? [] : (page?.results ?? [])) as unknown as SCIMUserRow[];
        const resources = rows.map((row) =>
          projectSCIMResourceAttributes(createUserResource(ctx.context.baseURL, toSCIMUser(row)), projection),
        );
        return ctx.json({
          schemas: [SCIM_LIST_RESPONSE_SCHEMA],
          totalResults: total,
          startIndex: pagination.startIndex,
          itemsPerPage: resources.length,
          Resources: resources,
        });
      },
    ),
  };
}
