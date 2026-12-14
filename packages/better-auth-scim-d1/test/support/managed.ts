// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-managed-connections.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { betterAuth } from 'better-auth';

import type {
  SCIMAuthenticationOptions,
  SCIMConnectionOptions,
  SCIMCredentialHashOptions,
} from '../../src/configuration.ts';
import { scimD1 } from '../../src/scim-d1.ts';
import { ALL_SCOPES, BASE_URL, createTestAuth, HASH_SECRET, scimHeaders, SECRET } from './auth.ts';
import { connectionProbePlugin } from './connection-probe.ts';
import { testDatabase } from './database.ts';

export const DAY = 24 * 60 * 60 * 1_000;
export const MANAGED_ENDPOINTS = [
  'createSCIMManagedConnection',
  'listSCIMManagedConnections',
  'getSCIMManagedConnection',
  'rotateSCIMManagedCredential',
  'revokeSCIMManagedCredential',
  'listSCIMManagedConnectionEvents',
] as const;

let creationRequestSequence = 0;
export function createCreationRequestId(): string {
  creationRequestSequence += 1;
  return `managed-connection-test-request-${creationRequestSequence}`;
}

/** A test instance with the managed catalog and the connection probe; `create` issues a connection. */
export async function createManagedInstance(
  options: {
    maxActiveCredentials?: number;
    lastUsedWriteIntervalSeconds?: number;
    connections?: readonly SCIMConnectionOptions[];
    verifyBearerToken?: SCIMAuthenticationOptions['verifyBearerToken'];
    /** The credential hash key; defaults to `HASH_SECRET` as a single secret. */
    hash?: SCIMCredentialHashOptions;
  } = {},
) {
  const {
    connections = [],
    verifyBearerToken,
    maxActiveCredentials,
    lastUsedWriteIntervalSeconds,
    hash = { credentialHashSecret: HASH_SECRET },
  } = options;
  const instance = await createTestAuth(
    {
      connections,
      managedConnections: {
        ...hash,
        ...(maxActiveCredentials === undefined ? {} : { maxActiveCredentials }),
        ...(lastUsedWriteIntervalSeconds === undefined ? {} : { lastUsedWriteIntervalSeconds }),
      },
      ...(verifyBearerToken ? { authentication: { verifyBearerToken } } : {}),
    },
    { probe: true },
  );
  const probe = async (token: string, method: 'GET' | 'POST' = 'GET') =>
    await instance.request('/scim/v2/Probe', {
      method,
      headers: scimHeaders(token),
      body: method === 'POST' ? '{}' : null,
    });
  const create = async (overrides: Record<string, unknown> = {}) =>
    await instance.api.createSCIMManagedConnection({
      body: {
        creationRequestId: createCreationRequestId(),
        provisioningDomainId: 'organization-acme',
        actorId: 'admin-acme',
        scopes: ALL_SCOPES,
        expiresAt: new Date(Date.now() + DAY),
        ...overrides,
      },
    });
  return { ...instance, probe, create };
}

export const credentialRow = async (credentialId: string) =>
  await testDatabase()
    .prepare('SELECT * FROM scim_managed_credential WHERE id = ?')
    .bind(credentialId)
    .first();

/**
 * Authenticates a token through the connection middleware of another deployment over the same
 * database, one configured with the given credential hash key. The database is left as it is.
 */
export function createManagedProbe(hash: SCIMCredentialHashOptions, lastUsedWriteIntervalSeconds = 3600) {
  const auth = betterAuth({
    secret: SECRET,
    baseURL: BASE_URL,
    database: testDatabase(),
    plugins: [
      connectionProbePlugin({
        database: testDatabase(),
        managedConnections: { ...hash, lastUsedWriteIntervalSeconds },
      }),
    ],
  });
  return async (token: string): Promise<number> =>
    (await auth.handler(new Request(`${BASE_URL}/api/auth/scim/v2/Probe`, { headers: scimHeaders(token) })))
      .status;
}

/** The managed endpoints of another deployment over the same database, with the given credential hash key. */
export function createManagedApi(hash: SCIMCredentialHashOptions, maxActiveCredentials = 5) {
  return betterAuth({
    secret: SECRET,
    baseURL: BASE_URL,
    database: testDatabase(),
    plugins: [scimD1({ database: testDatabase(), managedConnections: { ...hash, maxActiveCredentials } })],
  }).api;
}
