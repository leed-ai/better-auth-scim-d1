// SPDX-License-Identifier: MIT

export const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_ENTERPRISE_USER_SCHEMA = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
export const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const SCIM_ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
export const SCIM_MEDIA_TYPE = 'application/scim+json';

/** The init of a SCIM request: an optional bearer token and an optional JSON body. */
export function scimInit(
  options: { method?: string; token?: string | undefined; body?: unknown } = {},
): RequestInit {
  const headers = new Headers({ accept: SCIM_MEDIA_TYPE });
  if (options.token) headers.set('authorization', `Bearer ${options.token}`);
  if (options.body !== undefined) headers.set('content-type', SCIM_MEDIA_TYPE);
  return {
    method: options.method ?? 'GET',
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  };
}

/** Reads a nested value from parsed JSON by keys and indexes, without asserting its type. */
export function at(value: unknown, ...path: readonly (string | number)[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof key === 'number') current = Array.isArray(current) ? current[key] : undefined;
    else if (typeof current === 'object' && current !== null && !Array.isArray(current)) {
      current = Object.entries(current).find(([name]) => name === key)?.[1];
    } else current = undefined;
  }
  return current;
}
