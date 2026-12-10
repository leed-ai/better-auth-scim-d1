// SPDX-License-Identifier: MIT
import { scimD1 } from '@leed-ai/better-auth-scim-d1';
import { betterAuth } from 'better-auth';

import { captureExchange } from './capture.ts';

/** The example deployment's bindings and secrets (wrangler.jsonc, .dev.vars). */
export interface Env {
  /** The D1 database Better Auth and the plugin share. */
  readonly DB: D1Database;
  /** Better Auth's secret. */
  readonly BETTER_AUTH_SECRET: string;
  /** The HMAC secret managed SCIM tokens are digested with; at least 32 characters. */
  readonly SCIM_CREDENTIAL_HASH_SECRET: string;
  /** The bearer token the example's admin routes require; at least 16 characters. */
  readonly ADMIN_TOKEN: string;
  /** The public origin, when the Worker is reached through a tunnel or proxy; defaults to the request's origin. */
  readonly BETTER_AUTH_URL?: string;
  /**
   * Capture mode, for local validation runs only: when set, every SCIM request and its response is
   * POSTed as JSON (without the Authorization header) to this URL, which `bun run validate:serve`
   * points at a receiver that writes each one to a file.
   */
  readonly SCIM_CAPTURE_URL?: string;
}

/** The roles the example application knows, strongest first. */
const ROLES = ['admin', 'member'] as const;

/**
 * Better Auth on D1 with SCIM provisioning. Identity providers manage users and groups through
 * `/api/auth/scim/v2`; a Group named "Admins" maps to the admin role, every other Group to member.
 * The projection hook keeps the application's own `app_membership` table in step, as statements that
 * commit in the SCIM request's batch.
 */
function createAuth(env: Env, baseURL: string) {
  return betterAuth({
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    plugins: [
      scimD1({
        database: env.DB,
        managedConnections: {
          credentialHashSecret: env.SCIM_CREDENTIAL_HASH_SECRET,
          // Two live tokens per connection: the current one and the one being rotated out.
          maxActiveCredentials: 2,
        },
        compatibility: { microsoftEntra: { acceptLegacyGroupSchema: true } },
        projection: {
          roles: {
            map: ({ source }) => [source.displayName.toLowerCase() === 'admins' ? 'admin' : 'member'],
            exists: ({ role }) => ROLES.some((known) => known === role),
          },
          reconcileUser(state, { database, now }) {
            const role =
              ROLES.find((known) => state.grants.some((grant) => grant.role === known)) ?? 'member';
            if (state.sources.length === 0) {
              return [
                database
                  .prepare('DELETE FROM app_membership WHERE provisioning_domain_id = ? AND user_id = ?')
                  .bind(state.provisioningDomainId, state.userId),
              ];
            }
            return [
              database
                .prepare(
                  'INSERT INTO app_membership (provisioning_domain_id, user_id, role, active, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (provisioning_domain_id, user_id) DO UPDATE SET role = excluded.role, active = excluded.active, updated_at = excluded.updated_at',
                )
                .bind(
                  state.provisioningDomainId,
                  state.userId,
                  role,
                  state.active ? 1 : 0,
                  now.toISOString(),
                ),
            ];
          },
        },
      }),
    ],
  });
}

type ExampleAuth = ReturnType<typeof createAuth>;

const DAY = 24 * 60 * 60 * 1000;
const SCOPES = ['scim.users.read', 'scim.users.write', 'scim.groups.read', 'scim.groups.write'] as const;

function readBody(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function text(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * The example's own admin API over the plugin's server-only connection management: create a
 * connection (its first token is shown once), rotate its token, revoke an old token. The plugin
 * never exposes these over HTTP; an application decides who may call them, here anyone holding
 * ADMIN_TOKEN.
 */
async function handleAdmin(auth: ExampleAuth, request: Request, pathname: string): Promise<Response> {
  const body = readBody(await request.json().catch(() => ({})));
  const provisioningDomainId = text(body, 'provisioningDomainId') ?? 'example-tenant';
  const actorId = 'example-admin';
  const expiresAt = new Date(Date.now() + 90 * DAY);
  if (pathname === '/admin/scim/connections') {
    const created = await auth.api.createSCIMManagedConnection({
      body: {
        creationRequestId: crypto.randomUUID(),
        provisioningDomainId,
        actorId,
        scopes: SCOPES,
        expiresAt,
      },
    });
    return Response.json(created, { status: 201 });
  }
  const connectionId = text(body, 'connectionId');
  if (!connectionId) return Response.json({ error: 'connectionId is required' }, { status: 400 });
  if (pathname === '/admin/scim/rotate') {
    return Response.json(
      await auth.api.rotateSCIMManagedCredential({
        body: { connectionId, provisioningDomainId, actorId, scopes: SCOPES, expiresAt },
      }),
    );
  }
  const credentialId = text(body, 'credentialId');
  if (pathname === '/admin/scim/revoke' && credentialId) {
    return Response.json(
      await auth.api.revokeSCIMManagedCredential({
        body: { connectionId, provisioningDomainId, credentialId, actorId },
      }),
    );
  }
  return Response.json({ error: 'not found' }, { status: 404 });
}

function isAdmin(request: Request, env: Env): boolean {
  return env.ADMIN_TOKEN.length >= 16 && request.headers.get('authorization') === `Bearer ${env.ADMIN_TOKEN}`;
}

/**
 * Serves the example: Better Auth (and its SCIM endpoints) under `/api/auth`, the admin routes that
 * manage SCIM connections under `/admin/scim`, and `GET /health`.
 */
export async function handleExampleRequest(
  request: Request,
  env: Env,
  waitUntil: (promise: Promise<unknown>) => void = () => undefined,
): Promise<Response> {
  const url = new URL(request.url);
  const auth = createAuth(env, env.BETTER_AUTH_URL ?? url.origin);
  if (env.SCIM_CAPTURE_URL && url.pathname.startsWith('/api/auth/scim/v2/')) {
    const captureURL = env.SCIM_CAPTURE_URL;
    const body = await request.clone().text();
    const response = await auth.handler(request);
    const exchange = await captureExchange(request, body, response);
    waitUntil(
      fetch(captureURL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(exchange),
      }).catch(() => undefined),
    );
    return response;
  }
  if (url.pathname.startsWith('/api/auth/')) return await auth.handler(request);
  if (url.pathname.startsWith('/admin/scim/') && request.method === 'POST') {
    if (!isAdmin(request, env)) return Response.json({ error: 'unauthorized' }, { status: 401 });
    return await handleAdmin(auth, request, url.pathname);
  }
  if (request.method === 'GET' && url.pathname === '/health') {
    const row = await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    return Response.json({ database: row?.ok === 1 });
  }
  return Response.json({ error: 'not found' }, { status: 404 });
}
