// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/group-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { createAuthEndpoint } from 'better-auth/api';

import { scimAttributeProjectionQuerySchema, scimCollectionQuerySchema } from './collection-query-types.ts';
import { parseSCIMCollectionQuery } from './collection-query.ts';
import type { SCIMConnectionMiddleware } from './connection-authentication.ts';
import { groupEndpointMetadata } from './group-endpoint-metadata.ts';
import { normalizeGroupMemberIds, patchSCIMGroupBodySchema } from './group-patch.ts';
import { patchSCIMGroupResource } from './group-patch-write.ts';
import {
  createProjectedGroupResource,
  createProjectedGroupResources,
  groupLocation,
  requireGroupAttributeProjection,
  SCIM_GROUP_FILTER_COLUMNS,
} from './group-resource.ts';
import { assertGroupConnectionDomainStable, findSCIMGroup, groupNotFound } from './group-store.ts';
import {
  createSCIMGroupResource,
  deleteSCIMGroupResource,
  replaceSCIMGroupResource,
  requireDisplayName,
} from './group-writes.ts';
import { SCIM_RESOURCE_SCHEMA_REGISTRY } from './resource-schema-registry.ts';
import { compileSCIMFilter } from './scim-filter-sql.ts';
import { createSCIMError } from './scim-error.ts';
import { type SCIMGroupRow, toSCIMGroup } from './scim-group-record.ts';
import type { SCIMRuntime } from './scim-runtime.ts';
import { quoteIdentifier as q } from './tables.ts';

const { inputSchema: APIGroupSchema } = SCIM_RESOURCE_SCHEMA_REGISTRY.Group;
const SCIM_LIST_RESPONSE_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';

function stateOf(body: {
  displayName: string;
  externalId?: string;
  members?: { value?: string; type?: string }[];
}) {
  return {
    displayName: requireDisplayName(body.displayName),
    externalId: body.externalId,
    memberIds: normalizeGroupMemberIds(body.members ?? []),
  };
}

/** The SCIM Group endpoints. */
export function createGroupEndpoints(runtime: SCIMRuntime, middleware: SCIMConnectionMiddleware) {
  const { store } = runtime;
  return {
    createSCIMGroup: createAuthEndpoint(
      '/scim/v2/Groups',
      {
        method: 'POST',
        body: APIGroupSchema,
        query: scimAttributeProjectionQuerySchema.optional(),
        metadata: groupEndpointMetadata('Create SCIM Group', '201', 'SCIM Group resource'),
        use: [middleware],
      },
      async (ctx) => {
        const projection = requireGroupAttributeProjection(ctx.query ?? {});
        const context = {
          ...runtime,
          auth: ctx.context,
          endpoint: ctx,
          connection: ctx.context.scimConnection,
        };
        const group = await createSCIMGroupResource(context, stateOf(ctx.body));
        const resource = await createProjectedGroupResource(store, ctx.context.baseURL, group, projection);
        const location = groupLocation(ctx.context.baseURL, group);
        ctx.setStatus(201);
        ctx.setHeader('location', location);
        ctx.setHeader('content-location', location);
        return ctx.json(resource);
      },
    ),
    getSCIMGroup: createAuthEndpoint(
      '/scim/v2/Groups/:groupId',
      {
        method: 'GET',
        query: scimAttributeProjectionQuerySchema.optional(),
        metadata: groupEndpointMetadata('Get SCIM Group', '200', 'SCIM Group resource'),
        use: [middleware],
      },
      async (ctx) => {
        const group =
          (await findSCIMGroup(store, ctx.context.scimConnection, ctx.params.groupId)) ?? groupNotFound();
        const projection = requireGroupAttributeProjection(ctx.query ?? {});
        const resource = await createProjectedGroupResource(store, ctx.context.baseURL, group, projection);
        return ctx.json(resource);
      },
    ),
    listSCIMGroups: createAuthEndpoint(
      '/scim/v2/Groups',
      {
        method: 'GET',
        query: scimCollectionQuerySchema.optional(),
        metadata: groupEndpointMetadata('List SCIM Groups', '200', 'SCIM Group list', true),
        use: [middleware],
      },
      async (ctx) => {
        const connection = ctx.context.scimConnection;
        await assertGroupConnectionDomainStable(store, connection);
        const parsed = parseSCIMCollectionQuery('Group', ctx.query ?? {});
        if (!parsed.ok) {
          throw createSCIMError('BAD_REQUEST', {
            detail: parsed.error.detail,
            scimType: parsed.error.scimType,
          });
        }
        const { filter, pagination, projection } = parsed.value;
        const compiled = filter
          ? compileSCIMFilter(filter, SCIM_GROUP_FILTER_COLUMNS)
          : { sql: '1', params: [] };
        const table = q(store.tables.group);
        const where = `connection_id = ? AND (${compiled.sql})`;
        const params = [connection.id, ...compiled.params];
        const [counted, page] = await store.database.batch<Record<string, unknown>>([
          store.database.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`).bind(...params),
          store.database
            .prepare(`SELECT * FROM ${table} WHERE ${where} ORDER BY order_key LIMIT ? OFFSET ?`)
            .bind(...params, pagination.count, pagination.offset),
        ]);
        // The page's rows are rows of the Group table, selected whole above.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const rows = (pagination.count === 0 ? [] : (page?.results ?? [])) as unknown as SCIMGroupRow[];
        const resources = await createProjectedGroupResources(
          store,
          ctx.context.baseURL,
          rows.map((row) => toSCIMGroup(row)),
          projection,
        );
        return ctx.json({
          schemas: [SCIM_LIST_RESPONSE_SCHEMA],
          totalResults: Number(counted?.results[0]?.['total'] ?? 0),
          startIndex: pagination.startIndex,
          itemsPerPage: resources.length,
          Resources: resources,
        });
      },
    ),
    replaceSCIMGroup: createAuthEndpoint(
      '/scim/v2/Groups/:groupId',
      {
        method: 'PUT',
        body: APIGroupSchema,
        query: scimAttributeProjectionQuerySchema.optional(),
        metadata: groupEndpointMetadata('Replace SCIM Group', '200', 'SCIM Group resource'),
        use: [middleware],
      },
      async (ctx) => {
        const projection = requireGroupAttributeProjection(ctx.query ?? {});
        const context = {
          ...runtime,
          auth: ctx.context,
          endpoint: ctx,
          connection: ctx.context.scimConnection,
        };
        const group = await replaceSCIMGroupResource(context, ctx.params.groupId, stateOf(ctx.body));
        const resource = await createProjectedGroupResource(store, ctx.context.baseURL, group, projection);
        ctx.setHeader('location', groupLocation(ctx.context.baseURL, group));
        return ctx.json(resource);
      },
    ),
    patchSCIMGroup: createAuthEndpoint(
      '/scim/v2/Groups/:groupId',
      {
        method: 'PATCH',
        body: patchSCIMGroupBodySchema,
        query: scimAttributeProjectionQuerySchema.optional(),
        metadata: groupEndpointMetadata('Patch SCIM Group', '200', 'Updated SCIM Group resource'),
        use: [middleware],
      },
      async (ctx) => {
        const projection = requireGroupAttributeProjection(ctx.query ?? {});
        const context = {
          ...runtime,
          auth: ctx.context,
          endpoint: ctx,
          connection: ctx.context.scimConnection,
        };
        const group = await patchSCIMGroupResource(context, ctx.params.groupId, ctx.body.Operations);
        const resource = await createProjectedGroupResource(store, ctx.context.baseURL, group, projection);
        ctx.setHeader('location', groupLocation(ctx.context.baseURL, group));
        return ctx.json(resource);
      },
    ),
    deleteSCIMGroup: createAuthEndpoint(
      '/scim/v2/Groups/:groupId',
      {
        method: 'DELETE',
        metadata: groupEndpointMetadata('Delete SCIM Group', '204', 'SCIM Group deleted'),
        use: [middleware],
      },
      async (ctx) => {
        const context = {
          ...runtime,
          auth: ctx.context,
          endpoint: ctx,
          connection: ctx.context.scimConnection,
        };
        await deleteSCIMGroupResource(context, ctx.params.groupId);
        ctx.setStatus(204);
        return;
      },
    ),
  };
}
