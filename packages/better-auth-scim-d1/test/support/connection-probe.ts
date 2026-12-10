// SPDX-License-Identifier: MIT
import type { BetterAuthPlugin } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';

import type { SCIMOptions } from '../../src/configuration.ts';
import { createSCIMConnectionMiddleware } from '../../src/connection-authentication.ts';
import { resolveSCIMD1TableNames } from '../../src/tables.ts';

/**
 * A test plugin whose endpoints only authenticate: each answers the connection and principal the
 * SCIM connection middleware resolved. `/scim/v2/Probe` needs a Users scope, `/scim/v2/Groups/Probe`
 * a Groups scope; GET needs read, POST write.
 */
export function connectionProbePlugin(options: SCIMOptions) {
  const middleware = createSCIMConnectionMiddleware(options, {
    database: options.database,
    tables: resolveSCIMD1TableNames(options.tables),
  });
  return {
    id: 'scim-connection-probe',
    endpoints: {
      probeUsersRead: createAuthEndpoint(
        '/scim/v2/Probe',
        { method: 'GET', use: [middleware] },
        async (ctx) =>
          ctx.json({ connection: ctx.context.scimConnection, principal: ctx.context.scimPrincipal }),
      ),
      probeUsersWrite: createAuthEndpoint(
        '/scim/v2/Probe',
        {
          method: 'POST',
          use: [middleware],
          metadata: { allowedMediaTypes: ['application/json', 'application/scim+json'] },
        },
        async (ctx) =>
          ctx.json({ connection: ctx.context.scimConnection, principal: ctx.context.scimPrincipal }),
      ),
      probeGroupsRead: createAuthEndpoint(
        '/scim/v2/Groups/Probe',
        { method: 'GET', use: [middleware] },
        async (ctx) =>
          ctx.json({ connection: ctx.context.scimConnection, principal: ctx.context.scimPrincipal }),
      ),
    },
  } satisfies BetterAuthPlugin;
}
