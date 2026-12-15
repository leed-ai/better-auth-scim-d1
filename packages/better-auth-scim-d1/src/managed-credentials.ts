// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/managed-connections.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { APIError } from 'better-auth/api';
import { generateRandomString } from 'better-auth/crypto';
import * as z from 'zod';

import type { SCIMManagedConnectionOptions, SCIMPrincipal, SCIMScope } from './configuration.ts';
import {
  formatManagedHashVersion,
  parseManagedHashVersion,
  type ResolvedCredentialHashKeys,
  resolveCredentialHashKeys,
  signManagedToken,
  verifyManagedTokenDigest,
} from './credential-hash-keys.ts';
import type { SCIMD1Store } from './request-plan.ts';
import { quoteIdentifier as q } from './tables.ts';

export const SCIM_MANAGED_CONNECTION_ID_PREFIX = 'ba_scim_connection_';
export const SCIM_MANAGED_CREDENTIAL_ID_PREFIX = 'ba_scim_credential_';

const SCIM_MANAGED_DEFAULT_MAX_ACTIVE_CREDENTIALS = 5;
const SCIM_MANAGED_DEFAULT_LAST_USED_WRITE_INTERVAL_SECONDS = 300;
const SCIM_MANAGED_IDENTIFIER_LENGTH = 32;
const SCIM_MANAGED_SECRET_LENGTH = 48;

export const scimScopeSchema = z.enum([
  'scim.users.read',
  'scim.users.write',
  'scim.groups.read',
  'scim.groups.write',
]);

/** Managed connection options with their defaults applied. */
export interface ResolvedManagedConnectionOptions {
  readonly credentialHashKeys: ResolvedCredentialHashKeys;
  readonly maxActiveCredentials: number;
  readonly lastUsedWriteIntervalSeconds: number;
}

export function resolveManagedConnectionOptions(
  options: SCIMManagedConnectionOptions,
): ResolvedManagedConnectionOptions {
  return {
    credentialHashKeys: resolveCredentialHashKeys(options),
    maxActiveCredentials: options.maxActiveCredentials ?? SCIM_MANAGED_DEFAULT_MAX_ACTIVE_CREDENTIALS,
    lastUsedWriteIntervalSeconds:
      options.lastUsedWriteIntervalSeconds ?? SCIM_MANAGED_DEFAULT_LAST_USED_WRITE_INTERVAL_SECONDS,
  };
}

/** A new opaque identifier with the given prefix. */
export function generateOpaqueIdentifier(prefix: string): string {
  return `${prefix}${generateRandomString(SCIM_MANAGED_IDENTIFIER_LENGTH, 'a-z', 'A-Z', '0-9', '-_')}`;
}

/** A new bearer token for a credential: its id, a dot, and a random secret. */
export function createManagedToken(credentialId: string): string {
  const secret = generateRandomString(SCIM_MANAGED_SECRET_LENGTH, 'a-z', 'A-Z', '0-9', '-_');
  return `${credentialId}.${secret}`;
}

/** A token's digest under the current key, and the `hash_version` that records that key. */
export interface ManagedTokenDigest {
  readonly tokenDigest: string;
  readonly hashVersion: string;
}

/** The HMAC-SHA-256 digest a token is stored as, always made with the current key. */
export async function digestManagedToken(
  token: string,
  options: ResolvedManagedConnectionOptions,
): Promise<ManagedTokenDigest> {
  const { currentVersion, keys } = options.credentialHashKeys;
  const key = keys.get(currentVersion);
  if (key === undefined) throw new Error('SCIM managed credential hash key ring has no current key');
  return {
    tokenDigest: await signManagedToken(key, token),
    hashVersion: formatManagedHashVersion(currentVersion),
  };
}

/** Parses a stored scope policy; a corrupt policy is a server error, never a grant. */
export function parseManagedScopes(serializedScopes: string): readonly SCIMScope[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serializedScopes);
  } catch {
    throw new APIError('INTERNAL_SERVER_ERROR', {
      message: 'Managed SCIM credential scope policy is invalid',
    });
  }
  const result = z.array(scimScopeSchema).min(1).safeParse(parsed);
  if (!result.success || new Set(result.data).size !== result.data.length) {
    throw new APIError('INTERNAL_SERVER_ERROR', {
      message: 'Managed SCIM credential scope policy is invalid',
    });
  }
  return result.data;
}

export function isManagedSCIMBearerToken(token: string): boolean {
  return token.startsWith(SCIM_MANAGED_CREDENTIAL_ID_PREFIX);
}

function parseManagedCredentialId(token: string): string | undefined {
  return /^(ba_scim_credential_[A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token)?.[1];
}

interface VerifiedCredentialRow {
  id: string;
  token_digest: string;
  hash_version: string;
  status: string;
  scopes: string;
  expires_at: string;
  last_used_at: string | null;
  connection_id: string;
  provisioning_domain_id: string;
  connection_status: string;
}

/**
 * Rewrites a genuine token's digest under the current key. The update is conditional on the digest
 * and version that were read, so of concurrent requests at most one rewrites, and a digest another
 * request already changed is left alone. Its failure never changes the outcome; the next use of
 * the token tries again.
 */
async function rehashManagedCredential(
  store: SCIMD1Store,
  token: string,
  row: VerifiedCredentialRow,
  options: ResolvedManagedConnectionOptions,
): Promise<void> {
  try {
    const { tokenDigest, hashVersion } = await digestManagedToken(token, options);
    await store.database
      .prepare(
        `UPDATE ${q(store.tables.managedCredential)} SET token_digest = ?, hash_version = ? WHERE id = ? AND token_digest = ? AND hash_version = ?`,
      )
      .bind(tokenDigest, hashVersion, row.id, row.token_digest, row.hash_version)
      .run();
  } catch {
    // Moving a digest to the current key is maintenance and cannot change authorization.
  }
}

/** A verified managed token, and the bookkeeping writes to make once the request is authorized. */
export interface VerifiedManagedSCIMBearerToken {
  readonly principal: SCIMPrincipal;
  /**
   * Rewrites a digest made with an older key under the current key, and records when the credential
   * was last used, at most once per `lastUsedWriteIntervalSeconds`. Both writes are separate from any
   * request's batch, and their failure never changes the outcome. The caller runs this only once the
   * request has been authorized, so a refused request writes nothing.
   */
  readonly recordUse: () => Promise<void>;
}

/**
 * Authenticates a managed bearer token: the credential must be active, unexpired, match its
 * digest under the key version the digest records, and belong to an active connection. Reads only;
 * the writes a use leads to are returned as `recordUse`.
 */
export async function verifyManagedSCIMBearerToken(
  store: SCIMD1Store,
  token: string,
  options: ResolvedManagedConnectionOptions,
): Promise<VerifiedManagedSCIMBearerToken | undefined> {
  const credentialId = parseManagedCredentialId(token);
  if (!credentialId) return undefined;
  const credentials = q(store.tables.managedCredential);
  const connections = q(store.tables.managedConnection);
  const row = await store.database
    .prepare(
      `SELECT c.id, c.token_digest, c.hash_version, c.status, c.scopes, c.expires_at, c.last_used_at, c.connection_id, m.provisioning_domain_id, m.status AS connection_status FROM ${credentials} c JOIN ${connections} m ON m.id = c.connection_id WHERE c.id = ?`,
    )
    .bind(credentialId)
    .first<VerifiedCredentialRow>();
  const now = new Date();
  if (!row || row.status !== 'active' || new Date(row.expires_at).getTime() <= now.getTime()) {
    return undefined;
  }
  // The digest is checked with the key version it records; an unknown format or a version no
  // longer in the ring refuses the token.
  const keyVersion = parseManagedHashVersion(row.hash_version);
  const key = keyVersion === undefined ? undefined : options.credentialHashKeys.keys.get(keyVersion);
  if (keyVersion === undefined || key === undefined) return undefined;
  const validDigest = await verifyManagedTokenDigest(key, token, row.token_digest);
  if (!validDigest || row.connection_status !== 'active') return undefined;

  const recordUse = async () => {
    if (keyVersion !== options.credentialHashKeys.currentVersion) {
      await rehashManagedCredential(store, token, row, options);
    }
    const lastUsedAt = row.last_used_at === null ? null : new Date(row.last_used_at);
    const usedAt = new Date();
    const updateDue =
      !lastUsedAt || lastUsedAt.getTime() + options.lastUsedWriteIntervalSeconds * 1_000 <= usedAt.getTime();
    if (!updateDue) return;
    try {
      await store.database
        .prepare(
          `UPDATE ${credentials} SET last_used_at = ? WHERE id = ? AND status = 'active' AND last_used_at IS ?`,
        )
        .bind(usedAt.toISOString(), row.id, row.last_used_at)
        .run();
    } catch {
      // Last-used accounting is best effort and cannot change authorization.
    }
  };

  return {
    principal: {
      type: 'managed-bearer',
      connectionId: row.connection_id,
      provisioningDomainId: row.provisioning_domain_id,
      credentialId,
      scopes: parseManagedScopes(row.scopes),
      expiresAt: new Date(row.expires_at),
    },
    recordUse,
  };
}
