// SPDX-License-Identifier: MIT
import { scimD1 } from '@leed-ai/better-auth-scim-d1';

/** The example deployment's bindings (wrangler.jsonc). */
export interface Env {
  /** The D1 database the plugin and Better Auth share. */
  readonly DB: D1Database;
}

const SCIM_ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

/**
 * GET /health reports the plugin id and whether the D1 binding answers. Every other path answers
 * a SCIM 501 error until the plugin serves its endpoints.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Until the example serves SCIM, the plugin is built with a verifier that accepts no token.
    const plugin = scimD1({ database: env.DB, authentication: { verifyBearerToken: () => null } });
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/health') {
      const row = await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
      return Response.json({ plugin: plugin.id, database: row?.ok === 1 });
    }
    return Response.json(
      { schemas: [SCIM_ERROR_SCHEMA], status: '501', detail: 'SCIM endpoints are not implemented yet.' },
      { status: 501, headers: { 'content-type': 'application/scim+json' } },
    );
  },
} satisfies ExportedHandler<Env>;
