// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-connections.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMBearerTokenVerification } from '../src/configuration.ts';
import { createTestAuth } from './support/auth.ts';
import { CONTRACT_MEDIA_TYPE, CONTRACT_USER_SCHEMA } from './support/contract-http.ts';
import { persisted } from './support/persisted.ts';

/** A verifier result whose scope the plugin does not know; parsed so its shape is not checked at compile time. */
const MALFORMED_SCOPES: SCIMBearerTokenVerification = JSON.parse(
  '{"connectionId":"workforce","credentialId":"oauth-client-1","scopes":["administrator"]}',
);

describe('SCIM connection credentials', () => {
  it('accepts overlapping bearer credentials and rejects an expired credential', async () => {
    const { api, fetch, baseURL } = await createTestAuth({
      connections: [
        {
          id: 'workforce',
          credentials: [
            { type: 'bearer', id: 'rotating-token-a', token: 'rotating-token-a' },
            {
              type: 'bearer',
              id: 'rotating-token-b',
              token: 'rotating-token-b',
              expiresAt: new Date(Date.now() + 60 * 60 * 1000),
            },
          ],
        },
      ],
    });
    const created = await api.createSCIMUser({
      body: { schemas: [CONTRACT_USER_SCHEMA], userName: 'ada@example.com' },
      headers: { authorization: 'Bearer rotating-token-a' },
    });
    const retrieved = await api.getSCIMUser({
      params: { userId: created.id },
      headers: { authorization: 'Bearer rotating-token-b' },
    });
    const retrievedResponse = await fetch(`${baseURL}/api/auth/scim/v2/Users/${created.id}`, {
      headers: { authorization: 'Bearer rotating-token-b' },
    });
    expect(retrieved.id).toBe(created.id);
    expect(retrievedResponse.headers.get('content-type')).toBe(CONTRACT_MEDIA_TYPE);
    expect(await persisted.scimUsers()).toContainEqual(
      expect.objectContaining({ id: created.id, connectionId: 'workforce' }),
    );

    const expired = await createTestAuth({
      connections: [
        {
          id: 'expired-workforce',
          credentials: [
            {
              type: 'bearer',
              id: 'expired-token',
              token: 'expired-token',
              expiresAt: new Date(Date.now() - 60 * 1000),
            },
          ],
        },
      ],
    });
    const expiredResponse = await expired.fetch(`${expired.baseURL}/api/auth/scim/v2/Users`, {
      headers: { authorization: 'Bearer expired-token' },
    });
    expect(expiredResponse.status).toBe(401);
    expect(expiredResponse.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');
  });

  it('authenticates verified OAuth bearer principals and enforces their scopes', async () => {
    const verifiedRequests: { method: string; path: string; token: string }[] = [];
    const { api, fetch, baseURL } = await createTestAuth({
      connections: [{ id: 'workforce', credentials: [] }],
      authentication: {
        verifyBearerToken(input) {
          verifiedRequests.push({ method: input.method, path: input.path, token: input.token });
          if (input.token === 'malformed-oauth-token') return MALFORMED_SCOPES;
          if (input.token !== 'oauth-write-token') return null;
          return { connectionId: 'workforce', credentialId: 'oauth-client-1', scopes: ['scim.users.write'] };
        },
      },
    });
    const authorization = { authorization: 'Bearer oauth-write-token' };
    const created = await api.createSCIMUser({
      body: { schemas: [CONTRACT_USER_SCHEMA], userName: 'oauth@example.com' },
      headers: authorization,
    });
    const listResponse = await fetch(`${baseURL}/api/auth/scim/v2/Users`, { headers: authorization });
    const malformedResponse = await fetch(`${baseURL}/api/auth/scim/v2/Users`, {
      headers: { authorization: 'Bearer malformed-oauth-token' },
    });
    expect(created.userName).toBe('oauth@example.com');
    expect(listResponse.status).toBe(403);
    expect(malformedResponse.status).toBe(401);
    expect(verifiedRequests).toEqual([
      { method: 'POST', path: '/scim/v2/Users', token: 'oauth-write-token' },
      { method: 'GET', path: '/scim/v2/Users', token: 'oauth-write-token' },
      { method: 'GET', path: '/scim/v2/Users', token: 'malformed-oauth-token' },
    ]);
  });
});
