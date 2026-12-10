// SPDX-License-Identifier: MIT
import { APIError } from 'better-auth/api';
import type { BetterAuthPlugin } from 'better-auth';

import type { SCIMOptions } from './configuration.ts';
import { createManagedConnectionReadEndpoints } from './managed-connection-endpoints.ts';
import { createManagedCredentialEndpoints } from './managed-credential-endpoints.ts';
import {
  type ResolvedManagedConnectionOptions,
  resolveManagedConnectionOptions,
} from './managed-credentials.ts';
import { validateSCIMOptions } from './options-validation.ts';
import type { SCIMD1Store } from './request-plan.ts';
import { resolveSCIMD1TableNames } from './tables.ts';

/** Options for {@link scimD1}. */
export type ScimD1Options = SCIMOptions;

/** The id the plugin registers under in Better Auth's plugin list. */
export const SCIM_D1_PLUGIN_ID = 'scim-d1';

function createPlugin(options: SCIMOptions) {
  const store: SCIMD1Store = { database: options.database, tables: resolveSCIMD1TableNames(options.tables) };
  const managed = options.managedConnections
    ? resolveManagedConnectionOptions(options.managedConnections)
    : undefined;
  const requireManagedOptions = (): ResolvedManagedConnectionOptions => {
    if (!managed)
      throw new APIError('BAD_REQUEST', { message: 'SCIM managed connections are not configured' });
    return managed;
  };
  return {
    id: SCIM_D1_PLUGIN_ID,
    endpoints: {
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
