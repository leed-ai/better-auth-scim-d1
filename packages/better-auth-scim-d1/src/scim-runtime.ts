// SPDX-License-Identifier: MIT
import type { AuthContext, GenericEndpointContext } from 'better-auth';

import type { SCIMConnection, SCIMOptions } from './configuration.ts';
import type { SCIMD1Store } from './request-plan.ts';

/** One plugin instance: its options and its D1 store. */
export interface SCIMRuntime {
  readonly options: SCIMOptions;
  readonly store: SCIMD1Store;
}

/** What a SCIM write needs: the plugin, Better Auth's context, the endpoint call, and the authenticated connection. */
export interface SCIMRequestContext extends SCIMRuntime {
  readonly auth: AuthContext;
  readonly endpoint: GenericEndpointContext;
  readonly connection: SCIMConnection;
}
