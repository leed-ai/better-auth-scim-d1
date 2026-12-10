// SPDX-License-Identifier: MIT
import type { BetterAuthOptions } from 'better-auth';

import { createSCIMError } from './scim-error.ts';
import { SCIM_MEDIA_TYPE } from './scim-metadata.ts';

const SCIM_PREFIX = '/scim/v2';
const SEARCH_REQUEST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:SearchRequest';

/** RFC 7644 features the plugin does not offer, and advertises as unsupported where it can: 501. */
const UNSUPPORTED_FEATURES: readonly (readonly [RegExp, string])[] = [
  [
    /^\/scim\/v2\/\.search$/,
    'Searching across resource types is not supported; POST /Users/.search or /Groups/.search',
  ],
  [/^\/scim\/v2\/Bulk(?:\/|$)/, 'Bulk operations are not supported'],
  [/^\/scim\/v2\/Me(?:\/|$)/, 'The /Me endpoint is not supported'],
];

/** One registered SCIM route: a matcher for its path and the methods it answers. */
interface SCIMRoute {
  readonly pattern: RegExp;
  readonly methods: ReadonlySet<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A route path such as `/scim/v2/Users/:userId` as a matcher for one concrete path. */
function routePattern(path: string): RegExp {
  const segments = path
    .split('/')
    .map((segment) => (segment.startsWith(':') ? '[^/]+' : escapeRegExp(segment)));
  return new RegExp(`^${segments.join('/')}$`);
}

function scimErrorResponse(
  status: 'NOT_FOUND' | 'METHOD_NOT_ALLOWED' | 'NOT_IMPLEMENTED' | 'BAD_REQUEST' | 'UNSUPPORTED_MEDIA_TYPE',
  detail: string,
  options: { scimType?: 'invalidSyntax' | 'invalidValue'; allow?: string } = {},
): Response {
  const error = createSCIMError(status, {
    detail,
    ...(options.scimType ? { scimType: options.scimType } : {}),
  });
  return new Response(JSON.stringify(error.body), {
    status: error.statusCode,
    headers: { 'content-type': SCIM_MEDIA_TYPE, ...(options.allow ? { allow: options.allow } : {}) },
  });
}

/** Every HTTP route under `/scim/v2` that the Better Auth instance's plugins register, with its methods. */
function collectSCIMRoutes(plugins: BetterAuthOptions['plugins']): SCIMRoute[] {
  const byPath = new Map<string, Set<string>>();
  for (const plugin of plugins ?? []) {
    for (const endpoint of Object.values(plugin.endpoints ?? {})) {
      const path: unknown = endpoint.path;
      const options: unknown = endpoint.options;
      if (typeof path !== 'string' || !path.startsWith(`${SCIM_PREFIX}/`) || !isRecord(options)) continue;
      const metadata = options['metadata'];
      if (isRecord(metadata) && metadata['SERVER_ONLY'] === true) continue;
      const declared = options['method'];
      const methods = Array.isArray(declared) ? declared : [declared];
      const known = byPath.get(path) ?? new Set<string>();
      for (const method of methods) if (typeof method === 'string') known.add(method.toUpperCase());
      byPath.set(path, known);
    }
  }
  return [...byPath].map(([path, methods]) => ({ pattern: routePattern(path), methods }));
}

/**
 * Answers a SCIM request no endpoint will take with a SCIM error instead of an empty 404: a path no
 * registered route matches gets 404, and a method its routes do not serve gets 405 with `Allow`.
 * Anything a route answers is left to the router.
 */
export function createSCIMRouteGuard() {
  let routes: SCIMRoute[] | undefined;
  return (request: Request, plugins: BetterAuthOptions['plugins']): Response | undefined => {
    const pathname = new URL(request.url).pathname;
    const start = pathname.indexOf(`${SCIM_PREFIX}/`);
    if (start < 0 || request.method === 'OPTIONS') return undefined;
    const path = pathname.slice(start);
    const unsupported = UNSUPPORTED_FEATURES.find(([pattern]) => pattern.test(path));
    if (unsupported) return scimErrorResponse('NOT_IMPLEMENTED', unsupported[1]);
    routes ??= collectSCIMRoutes(plugins);
    const matching = routes.filter((route) => route.pattern.test(path));
    if (matching.length === 0) return scimErrorResponse('NOT_FOUND', `No SCIM endpoint serves ${path}`);
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const allowed = new Set(matching.flatMap((route) => [...route.methods]));
    if (allowed.has(method) || allowed.has('*')) return undefined;
    return scimErrorResponse('METHOD_NOT_ALLOWED', `${request.method} is not supported on ${path}`, {
      allow: [...allowed].toSorted().join(', '),
    });
  };
}

function searchQuery(body: Record<string, unknown>): URLSearchParams | string {
  const schemas = body['schemas'];
  if (!Array.isArray(schemas) || !schemas.includes(SEARCH_REQUEST_SCHEMA)) {
    return `A search request must declare the ${SEARCH_REQUEST_SCHEMA} schema`;
  }
  const query = new URLSearchParams();
  for (const key of ['attributes', 'excludedAttributes'] as const) {
    const value = body[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
      return `${key} must be an array of attribute names`;
    }
    query.set(key, value.join(','));
  }
  const filter = body['filter'];
  if (filter !== undefined) {
    if (typeof filter !== 'string') return 'filter must be a string';
    query.set('filter', filter);
  }
  for (const key of ['startIndex', 'count'] as const) {
    const value = body[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isInteger(value)) return `${key} must be an integer`;
    query.set(key, String(value));
  }
  return query;
}

/**
 * Turns `POST /Users/.search` and `POST /Groups/.search` (RFC 7644 section 3.4.3) into the `GET`
 * list query with the same filter, pagination and attribute selection, which answers it with the
 * same ListResponse. Sorting is not supported, so `sortBy` and `sortOrder` are ignored as on `GET`.
 */
export async function rewriteSCIMSearchRequest(
  request: Request,
): Promise<{ request: Request } | { response: Response } | undefined> {
  const url = new URL(request.url);
  const match = /^(.*\/scim\/v2\/(?:Users|Groups))\/\.search$/.exec(url.pathname);
  if (request.method !== 'POST' || !match?.[1]) return undefined;
  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json' && mediaType !== SCIM_MEDIA_TYPE) {
    return {
      response: scimErrorResponse(
        'UNSUPPORTED_MEDIA_TYPE',
        'SCIM requests must use application/scim+json or application/json',
      ),
    };
  }
  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return {
      response: scimErrorResponse('BAD_REQUEST', 'SCIM request body must contain valid JSON', {
        scimType: 'invalidSyntax',
      }),
    };
  }
  const query = isRecord(body) ? searchQuery(body) : 'A search request must be a JSON object';
  if (typeof query === 'string') {
    return { response: scimErrorResponse('BAD_REQUEST', query, { scimType: 'invalidValue' }) };
  }
  const headers = new Headers(request.headers);
  headers.delete('content-type');
  headers.delete('content-length');
  const target = new URL(match[1], url);
  target.search = query.toString();
  return { request: new Request(target, { method: 'GET', headers, signal: request.signal }) };
}
