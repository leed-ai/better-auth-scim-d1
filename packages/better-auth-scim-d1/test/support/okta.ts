// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-okta-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { createTestAuth } from './auth.ts';

export const OKTA_TOKEN = 'okta-conformance-token';

/** Okta's request headers: a bearer token, SCIM media types. */
export function oktaHeaders(authorization = `Bearer ${OKTA_TOKEN}`): Record<string, string> {
  return { accept: 'application/scim+json', authorization, 'content-type': 'application/scim+json' };
}

/** A test instance with the one static connection Okta authenticates against. */
export async function createOktaInstance() {
  const instance = await createTestAuth({
    connections: [
      {
        id: 'okta-conformance',
        credentials: [{ type: 'bearer', id: 'okta-conformance-token', token: OKTA_TOKEN }],
      },
    ],
  });
  const usersURL = `${instance.baseURL}/api/auth/scim/v2/Users`;
  const send = async (
    url: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    await instance.fetch(url, {
      method: init.method ?? 'GET',
      headers: init.headers ?? oktaHeaders(),
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const filterURL = (filter: string) => `${usersURL}?${new URLSearchParams({ filter }).toString()}`;
  return { ...instance, usersURL, send, filterURL };
}
