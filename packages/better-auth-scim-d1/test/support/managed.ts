// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-managed-connections.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMAuthenticationOptions, SCIMConnectionOptions } from '../../src/configuration.ts';
import { ALL_SCOPES, createTestAuth, HASH_SECRET, scimHeaders } from './auth.ts';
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
  } = {},
) {
  const { connections = [], verifyBearerToken, maxActiveCredentials, lastUsedWriteIntervalSeconds } = options;
  const instance = await createTestAuth(
    {
      connections,
      managedConnections: {
        credentialHashSecret: HASH_SECRET,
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
