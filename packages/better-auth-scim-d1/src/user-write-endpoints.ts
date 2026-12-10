// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { HIDE_METADATA } from '@better-auth/core/api';
import { createAuthEndpoint } from 'better-auth/api';

import { scimAttributeProjectionQuerySchema } from './collection-query-types.ts';
import type { SCIMConnectionMiddleware } from './connection-authentication.ts';
import { projectSCIMResourceAttributes } from './resource-attribute-projection.ts';
import { SCIM_RESOURCE_SCHEMA_REGISTRY } from './resource-schema-registry.ts';
import { SCIMErrorOpenAPISchemas } from './scim-error.ts';
import {
  createSCIMOpenAPIContent,
  defineSCIMEndpointMetadata,
  SCIM_REQUEST_MEDIA_TYPES,
} from './scim-metadata.ts';
import type { SCIMRuntime } from './scim-runtime.ts';
import { createSCIMUserResource } from './user-create.ts';
import { patchSCIMUserBodySchema } from './user-patch-state.ts';
import { createCanonicalSCIMUserProfile } from './user-profile.ts';
import { createUserResource, requireUserAttributeProjection, type SCIMUserState } from './user-resource.ts';
import type { APIUser } from './user-schemas.ts';
import { deleteSCIMUserResource, patchSCIMUserResource, replaceSCIMUserResource } from './user-update.ts';

const { inputSchema: APIUserSchema, openAPISchema: OpenAPIUserResourceSchema } =
  SCIM_RESOURCE_SCHEMA_REGISTRY.User;

function metadata(summary: string, status: '200' | '201' | '204', description: string) {
  return defineSCIMEndpointMetadata({
    ...HIDE_METADATA,
    allowedMediaTypes: SCIM_REQUEST_MEDIA_TYPES,
    openapi: {
      summary,
      responses: {
        [status]: {
          description,
          ...(status === '204' ? {} : { content: createSCIMOpenAPIContent(OpenAPIUserResourceSchema) }),
        },
        ...SCIMErrorOpenAPISchemas,
      },
    },
  });
}

function stateFromBody(body: APIUser): {
  state: SCIMUserState;
  profile: ReturnType<typeof createCanonicalSCIMUserProfile>;
} {
  const profile = createCanonicalSCIMUserProfile(body);
  return {
    profile,
    state: {
      userName: profile.userName,
      externalId: body.externalId,
      primaryEmail: profile.primaryEmail,
      emails: profile.emails,
      displayName: profile.displayName,
      attributes: profile.attributes,
      active: body.active !== false,
    },
  };
}

/** The SCIM User endpoints that write: POST, PUT, PATCH and DELETE. */
export function createUserWriteEndpoints(runtime: SCIMRuntime, middleware: SCIMConnectionMiddleware) {
  return {
    createSCIMUser: createAuthEndpoint(
      '/scim/v2/Users',
      {
        method: 'POST',
        body: APIUserSchema,
        query: scimAttributeProjectionQuerySchema.optional(),
        metadata: metadata(
          'Create SCIM User',
          '201',
          'SCIM User resource, created or reprovisioned from an inactive User with the same externalId',
        ),
        use: [middleware],
      },
      async (ctx) => {
        const projection = requireUserAttributeProjection(ctx.query ?? {});
        const { state, profile } = stateFromBody(ctx.body);
        const scimUser = await createSCIMUserResource(
          { ...runtime, auth: ctx.context, endpoint: ctx, connection: ctx.context.scimConnection },
          state,
          {
            ...profile.attributes,
            ...(ctx.body.externalId ? { externalId: ctx.body.externalId } : {}),
            userName: profile.userName,
            primaryEmail: profile.primaryEmail,
            displayName: profile.displayName,
            active: state.active,
          },
        );
        const resource = createUserResource(ctx.context.baseURL, scimUser);
        ctx.setStatus(201);
        ctx.setHeader('location', resource.meta.location);
        ctx.setHeader('content-location', resource.meta.location);
        return ctx.json(projectSCIMResourceAttributes(resource, projection));
      },
    ),
    replaceSCIMUser: createAuthEndpoint(
      '/scim/v2/Users/:userId',
      {
        method: 'PUT',
        body: APIUserSchema,
        query: scimAttributeProjectionQuerySchema.optional(),
        metadata: metadata('Replace SCIM User', '200', 'SCIM User resource'),
        use: [middleware],
      },
      async (ctx) => {
        const projection = requireUserAttributeProjection(ctx.query ?? {});
        const scimUser = await replaceSCIMUserResource(
          { ...runtime, auth: ctx.context, endpoint: ctx, connection: ctx.context.scimConnection },
          ctx.params.userId,
          stateFromBody(ctx.body).state,
        );
        const resource = createUserResource(ctx.context.baseURL, scimUser);
        ctx.setHeader('location', resource.meta.location);
        return ctx.json(projectSCIMResourceAttributes(resource, projection));
      },
    ),
    patchSCIMUser: createAuthEndpoint(
      '/scim/v2/Users/:userId',
      {
        method: 'PATCH',
        body: patchSCIMUserBodySchema,
        query: scimAttributeProjectionQuerySchema.optional(),
        metadata: metadata('Patch SCIM User', '200', 'Updated SCIM User resource'),
        use: [middleware],
      },
      async (ctx) => {
        const projection = requireUserAttributeProjection(ctx.query ?? {});
        const scimUser = await patchSCIMUserResource(
          { ...runtime, auth: ctx.context, endpoint: ctx, connection: ctx.context.scimConnection },
          ctx.params.userId,
          ctx.body.Operations,
        );
        const resource = createUserResource(ctx.context.baseURL, scimUser);
        ctx.setHeader('location', resource.meta.location);
        return ctx.json(projectSCIMResourceAttributes(resource, projection));
      },
    ),
    deleteSCIMUser: createAuthEndpoint(
      '/scim/v2/Users/:userId',
      {
        method: 'DELETE',
        metadata: metadata('Delete SCIM User', '204', 'SCIM User deleted'),
        use: [middleware],
      },
      async (ctx) => {
        await deleteSCIMUserResource(
          { ...runtime, auth: ctx.context, endpoint: ctx, connection: ctx.context.scimConnection },
          ctx.params.userId,
        );
        ctx.setStatus(204);
        return;
      },
    ),
  };
}
