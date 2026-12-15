// SPDX-License-Identifier: MIT
import { betterAuth } from 'better-auth';
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMConnectionAuthorization, SCIMConnectionAuthorizationInput } from '../src/configuration.ts';
import { scimD1 } from '../src/scim-d1.ts';
import {
  ALL_SCOPES,
  BASE_URL,
  createTestAuth,
  HASH_SECRET,
  rows,
  scimHeaders,
  SECRET,
} from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { credentialRow, DAY } from './support/managed.ts';

const KEY_2 = 'managed-test-key-version-2-at-least-32-characters';

/** An instance with managed tokens and a verifier, whose authorizeConnection answers `decision`. */
async function createInstance() {
  const calls: SCIMConnectionAuthorizationInput[] = [];
  const state: { decision: SCIMConnectionAuthorization } = { decision: undefined };
  const authorizeConnection = (input: SCIMConnectionAuthorizationInput) => {
    calls.push(input);
    return state.decision;
  };
  const instance = await createTestAuth({
    managedConnections: { credentialHashSecret: HASH_SECRET, lastUsedWriteIntervalSeconds: 0 },
    authentication: {
      verifyBearerToken: ({ token }) =>
        token === 'verified-token'
          ? {
              connection: { id: 'verified-tenant', provisioningDomainId: 'verified-tenant' },
              credentialId: 'verified-credential',
              scopes: ALL_SCOPES,
            }
          : null,
    },
    authorizeConnection,
  });
  const created = await instance.api.createSCIMManagedConnection({
    body: {
      creationRequestId: 'authorize-connection-tokens-1',
      provisioningDomainId: 'managed-tenant',
      actorId: 'admin',
      scopes: ALL_SCOPES,
      expiresAt: new Date(Date.now() + DAY),
    },
  });
  const send = async (token: string, path = '/Users') =>
    await instance.request(`/scim/v2${path}`, { headers: scimHeaders(token) });
  return { ...instance, calls, state, created, send, authorizeConnection };
}

describe('authorizeConnection with managed and verifier-issued tokens', () => {
  it('receives the managed connection and principal, and refuses without recording the use', async () => {
    const { send, calls, state, created } = await createInstance();
    state.decision = { action: 'reject', detail: 'Not entitled' };
    expect((await send(created.token)).status).toBe(403);
    expect(calls.at(-1)).toMatchObject({
      connection: { id: created.connection.connectionId, provisioningDomainId: 'managed-tenant' },
      principal: { type: 'managed-bearer', credentialId: created.credential.credentialId },
    });
    expect(await credentialRow(created.credential.credentialId)).toMatchObject({ last_used_at: null });
    state.decision = undefined;
    expect((await send(created.token)).status).toBe(200);
    expect((await credentialRow(created.credential.credentialId))?.['last_used_at']).toEqual(
      expect.any(String),
    );
  });

  it('does not move a refused token to the current hash key', async () => {
    const { created, authorizeConnection, state } = await createInstance();
    const database = testDatabase();
    const advanced = betterAuth({
      secret: SECRET,
      baseURL: BASE_URL,
      database,
      plugins: [
        scimD1({
          database,
          managedConnections: {
            credentialHashKeys: { currentVersion: 2, keys: { '1': HASH_SECRET, '2': KEY_2 } },
          },
          authorizeConnection,
        }),
      ],
    });
    const send = async () =>
      (
        await advanced.handler(
          new Request(`${BASE_URL}/api/auth/scim/v2/Users`, { headers: scimHeaders(created.token) }),
        )
      ).status;
    state.decision = { action: 'reject', detail: 'Suspended' };
    expect(await send()).toBe(403);
    expect(await credentialRow(created.credential.credentialId)).toMatchObject({ hash_version: 'v1' });
    state.decision = { action: 'allow' };
    expect(await send()).toBe(200);
    expect(await credentialRow(created.credential.credentialId)).toMatchObject({ hash_version: 'v1:k2' });
  });

  it('receives the connection a verifier resolved', async () => {
    const { send, calls, state } = await createInstance();
    expect((await send('verified-token')).status).toBe(200);
    expect(calls.at(-1)).toMatchObject({
      connection: { id: 'verified-tenant', provisioningDomainId: 'verified-tenant' },
      principal: { type: 'oauth-bearer', credentialId: 'verified-credential' },
    });
    state.decision = { action: 'reject', detail: 'No' };
    expect((await send('verified-token')).status).toBe(403);
  });

  it('lets a request through for null, as for undefined', async () => {
    const { send, state, created } = await createInstance();
    state.decision = null;
    expect((await send(created.token)).status).toBe(200);
    expect((await credentialRow(created.credential.credentialId))?.['last_used_at']).toEqual(
      expect.any(String),
    );
  });

  it('answers a SCIM 500 for a decision outside the contract, and never lets it through', async () => {
    const { send, state, created } = await createInstance();
    const malformed: unknown[] = [
      false,
      'allow',
      { action: 'deny' },
      { allowed: false },
      { action: 'allow', status: 403 },
      { action: 'reject' },
      { action: 'reject', detail: 'Teapot', status: 418 },
      { action: 'reject', detail: 'Unknown type', scimType: 'notAType' },
    ];
    for (const decision of malformed) {
      // A host programming error: the value is deliberately outside the declared type.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      state.decision = decision as SCIMConnectionAuthorization;
      const response = await send(created.token);
      expect({ decision, status: response.status }).toEqual({ decision, status: 500 });
      expect(await response.json()).toMatchObject({ detail: 'SCIM connection authorization failed' });
    }
    expect(await rows('scim_connection')).toEqual([]);
  });
});
