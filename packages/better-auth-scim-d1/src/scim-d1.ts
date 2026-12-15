// SPDX-License-Identifier: MIT
import { APIError } from 'better-auth/api';
import type { AuthContext, BetterAuthPlugin } from 'better-auth';

import type { SCIMOptions } from './configuration.ts';
import { createSCIMConnectionMiddleware } from './connection-authentication.ts';
import {
  getSCIMResourceType,
  getSCIMResourceTypes,
  getSCIMSchema,
  getSCIMSchemas,
  getSCIMServiceProviderConfig,
} from './discovery.ts';
import { createGroupEndpoints } from './group-endpoints.ts';
import { createManagedDecommissionEndpoint } from './managed-decommission.ts';
import { createManagedConnectionReadEndpoints } from './managed-connection-endpoints.ts';
import { createManagedCredentialEndpoints } from './managed-credential-endpoints.ts';
import {
  type ResolvedManagedConnectionOptions,
  resolveManagedConnectionOptions,
} from './managed-credentials.ts';
import { validateSCIMOptions } from './options-validation.ts';
import type { SCIMD1Store } from './request-plan.ts';
import { createReconciliationEndpoints } from './reconciliation-endpoints.ts';
import { normalizeSCIMRequest, restoreSCIMResponse, scimErrorAfterHook } from './request-normalization.ts';
import { createSCIMRouteGuard, rewriteSCIMSearchRequest } from './scim-routes.ts';
import { resolveSCIMD1TableNames } from './tables.ts';
import { createUserReadEndpoints } from './user-read-endpoints.ts';
import { createUserWriteEndpoints } from './user-write-endpoints.ts';

/** Options for {@link scimD1}. */
export type ScimD1Options = SCIMOptions;

/** The id the plugin registers under in Better Auth's plugin list. */
export const SCIM_D1_PLUGIN_ID = 'scim-d1';

function createPlugin(options: SCIMOptions) {
  const store: SCIMD1Store = {
    database: options.database,
    tables: resolveSCIMD1TableNames(options.tables),
    ...(options.betterAuthColumns ? { betterAuthColumns: options.betterAuthColumns } : {}),
  };
  const managed = options.managedConnections
    ? resolveManagedConnectionOptions(options.managedConnections)
    : undefined;
  const requireManagedOptions = (): ResolvedManagedConnectionOptions => {
    if (!managed)
      throw new APIError('BAD_REQUEST', { message: 'SCIM managed connections are not configured' });
    return managed;
  };
  const runtime = { options, store };
  const middleware = createSCIMConnectionMiddleware(options, store);
  const guardRoute = createSCIMRouteGuard();
  return {
    id: SCIM_D1_PLUGIN_ID,
    // Better Auth always passes its context; a direct call without one skips the route guard.
    async onRequest(incoming: Request, ctx?: AuthContext) {
      if (!new URL(incoming.url).pathname.includes('/scim/v2/')) return undefined;
      const search = await rewriteSCIMSearchRequest(incoming);
      if (search && 'response' in search) return search;
      const request = search?.request ?? incoming;
      const unrouted = ctx ? guardRoute(request, ctx.options.plugins) : undefined;
      if (unrouted) return { response: unrouted };
      return (await normalizeSCIMRequest(request, options)) ?? search;
    },
    async onResponse(response) {
      return await restoreSCIMResponse(response);
    },
    hooks: { after: [scimErrorAfterHook] },
    endpoints: {
      ...createUserWriteEndpoints(runtime, middleware),
      ...createUserReadEndpoints(runtime, middleware),
      ...createGroupEndpoints(runtime, middleware),
      ...createReconciliationEndpoints(runtime),
      getSCIMServiceProviderConfig,
      getSCIMSchemas,
      getSCIMSchema,
      getSCIMResourceTypes,
      getSCIMResourceType,
      decommissionSCIMManagedConnection: createManagedDecommissionEndpoint(runtime, () => {
        requireManagedOptions();
      }),
      ...createManagedCredentialEndpoints(store, requireManagedOptions),
      ...createManagedConnectionReadEndpoints(store, () => {
        requireManagedOptions();
      }),
    },
    options,
  } satisfies BetterAuthPlugin;
}

/** The Better Auth plugin returned by {@link scimD1}. */
export type SCIMD1Plugin = ReturnType<typeof createPlugin>;

/**
 * SCIM 2.0 provisioning for Better Auth on Cloudflare D1. Every request commits its writes in one
 * atomic `D1Database.batch()`.
 */
export function scimD1(options: ScimD1Options): SCIMD1Plugin {
  validateSCIMOptions(options);
  return createPlugin(options);
}

export type {
  SCIMAuthenticationOptions,
  SCIMBearerCredentialOptions,
  SCIMBetterAuthColumns,
  SCIMBearerTokenVerification,
  SCIMBearerTokenVerificationContext,
  SCIMBearerTokenVerificationInput,
  SCIMCompatibilityOptions,
  SCIMConnection,
  SCIMConnectionAuthorization,
  SCIMConnectionAuthorizationInput,
  SCIMConnectionOptions,
  SCIMCredentialHashKeyRing,
  SCIMCredentialHashOptions,
  SCIMManagedConnectionOptions,
  SCIMMicrosoftEntraCompatibilityOptions,
  SCIMOptions,
  SCIMPrincipal,
  SCIMScope,
} from './configuration.ts';
export type {
  SCIMAfterCommit,
  SCIMAuthorizationSource,
  SCIMHookRejection,
  SCIMHookStatements,
  SCIMIdentity,
  SCIMIdentityResolution,
  SCIMIdentityResolutionContext,
  SCIMIdentityResolutionInput,
  SCIMIdentitySource,
  SCIMIdentityState,
  SCIMProjectedRoleGrant,
  SCIMProjectedUserState,
  SCIMProjection,
  SCIMReadContext,
  SCIMReconciledProfile,
  SCIMReconcileContext,
  SCIMRoleExistenceInput,
  SCIMRoleMappingInput,
  SCIMRoleProjection,
  SCIMUserProfile,
  SCIMUserValidationInput,
  SCIMUserValidationOperation,
} from './hook-types.ts';
export type {
  SCIMManagedConnection,
  SCIMManagedConnectionEvent,
  SCIMManagedConnectionEventType,
  SCIMManagedConnectionStatus,
  SCIMManagedCredential,
  SCIMManagedCredentialStatus,
} from './managed-connection-store.ts';
export { SCIM_MANAGED_CREATION_REQUEST_ID_CONFLICT } from './managed-connection-store.ts';
export type { SCIMManagedAdditionalStatements, SCIMManagedChange } from './managed-credential-requests.ts';
export { SCIMAdditionalStatementsError } from './request-plan.ts';
export type {
  SCIMManagedCredentialKeyVersionCount,
  SCIMManagedCredentialKeyVersionSource,
} from './managed-credential-key-usage.ts';
export { countSCIMManagedCredentialKeyVersions } from './managed-credential-key-usage.ts';
export type { SCIMPendingProjectionResult } from './pending-projection.ts';
export type { SCIMCanonicalUser } from './user-resource-types.ts';
