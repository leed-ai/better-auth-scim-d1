// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-dynamic-authentication.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type {
  SCIMBearerTokenVerification,
  SCIMConnectionOptions,
  SCIMScope,
} from '../../src/configuration.ts';
import { ALL_SCOPES, createTestAuth, scimHeaders } from './auth.ts';
import { testDatabase } from './database.ts';

/** An application-owned credential row, kept by the test in its own D1 table. */
export interface DynamicCredential {
  id: string;
  token_hash: string;
  connection_id: string;
  provisioning_domain_id: string;
  credential_id: string;
  scopes: string;
  status: 'active' | 'revoked';
  expires_at: string | null;
  last_authenticated_at: string | null;
}

/** A verifier answer the test forces for one token: a result to return, or an error to throw. */
export type VerificationOverride = SCIMBearerTokenVerification | Error;

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * A test instance whose only authentication is an application verifier that reads credentials from
 * the plugin's D1 database, as a host application would.
 */
export async function createDynamicInstance(
  options: {
    connections?: readonly SCIMConnectionOptions[];
    overrides?: ReadonlyMap<string, VerificationOverride>;
    afterCredentialAccepted?: (credential: DynamicCredential) => void | Promise<void>;
  } = {},
) {
  const instance = await createTestAuth({
    connections: options.connections ?? [],
    authentication: {
      async verifyBearerToken({ token }, context) {
        const override = options.overrides?.get(token);
        if (override instanceof Error) throw override;
        if (override !== undefined) return override;
        const credential = await context.database
          .prepare('SELECT * FROM test_scim_credential WHERE token_hash = ?')
          .bind(await hashToken(token))
          .first<DynamicCredential>();
        if (!credential || credential.status !== 'active') return null;
        if (credential.expires_at && new Date(credential.expires_at).getTime() <= Date.now()) return null;
        await options.afterCredentialAccepted?.(credential);
        await context.database
          .prepare('UPDATE test_scim_credential SET last_authenticated_at = ? WHERE id = ?')
          .bind(new Date().toISOString(), credential.id)
          .run();
        const scopes: SCIMScope[] = JSON.parse(credential.scopes);
        return {
          connection: {
            id: credential.connection_id,
            provisioningDomainId: credential.provisioning_domain_id,
          },
          credentialId: credential.credential_id,
          scopes,
          ...(credential.expires_at ? { expiresAt: new Date(credential.expires_at) } : {}),
        };
      },
    },
  });
  await testDatabase()
    .prepare(
      'CREATE TABLE test_scim_credential (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, connection_id TEXT NOT NULL, provisioning_domain_id TEXT NOT NULL, credential_id TEXT NOT NULL, scopes TEXT NOT NULL, status TEXT NOT NULL, expires_at TEXT, last_authenticated_at TEXT)',
    )
    .run();
  const usersURL = `${instance.baseURL}/api/auth/scim/v2/Users`;
  const createUser = async (token: string, input: { userName: string; externalId?: string }) => {
    const response = await instance.fetch(usersURL, {
      method: 'POST',
      headers: scimHeaders(token),
      body: JSON.stringify({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], ...input }),
    });
    return { response, body: await response.json<Record<string, unknown>>() };
  };
  const listUsers = async (token: string) => {
    const response = await instance.fetch(usersURL, { headers: scimHeaders(token) });
    return {
      response,
      body: await response.json<{ totalResults: number; Resources: Record<string, unknown>[] }>(),
    };
  };
  return { ...instance, usersURL, createUser, listUsers };
}

/** Stores an application credential for a token. */
export async function addCredential(input: {
  token: string;
  connectionId: string;
  provisioningDomainId: string;
  credentialId?: string;
  scopes?: readonly SCIMScope[];
  expiresAt?: Date;
}): Promise<DynamicCredential> {
  const id = crypto.randomUUID();
  await testDatabase()
    .prepare(
      "INSERT INTO test_scim_credential (id, token_hash, connection_id, provisioning_domain_id, credential_id, scopes, status, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?)",
    )
    .bind(
      id,
      await hashToken(input.token),
      input.connectionId,
      input.provisioningDomainId,
      input.credentialId ?? `${input.connectionId}-credential`,
      JSON.stringify(input.scopes ?? ALL_SCOPES),
      input.expiresAt?.toISOString() ?? null,
    )
    .run();
  const stored = await credentialRow(id);
  if (!stored) throw new Error('Expected the credential row');
  return stored;
}

/** Reads one application credential row. */
export async function credentialRow(id: string): Promise<DynamicCredential | null> {
  return await testDatabase()
    .prepare('SELECT * FROM test_scim_credential WHERE id = ?')
    .bind(id)
    .first<DynamicCredential>();
}

/** Changes columns of one application credential row. */
export async function updateCredential(
  id: string,
  column: 'status' | 'provisioning_domain_id',
  value: string,
) {
  await testDatabase()
    .prepare(`UPDATE test_scim_credential SET ${column} = ? WHERE id = ?`)
    .bind(value, id)
    .run();
}
