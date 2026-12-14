// SPDX-License-Identifier: MIT
import { createHMAC } from '@better-auth/utils/hmac';

import type { SCIMCredentialHashKeyRing, SCIMManagedConnectionOptions } from './configuration.ts';

/**
 * Managed credential digests are HMAC-SHA-256 (algorithm `v1`) under one key of the ring. The
 * stored `hash_version` names both: `v1` is key version 1, `v1:k<n>` is key version `n`.
 */
const SCIM_MANAGED_HASH_ALGORITHM = 'v1';
const HASH_VERSION_PATTERN = /^v1(?::k([1-9][0-9]*))?$/;
const KEY_VERSION_PATTERN = /^[1-9][0-9]*$/;
const MIN_KEY_LENGTH = 32;

/** The key ring as the plugin uses it: keys by numeric version. */
export interface ResolvedCredentialHashKeys {
  readonly currentVersion: number;
  readonly keys: ReadonlyMap<number, string>;
}

/** The `hash_version` stored for a digest made with the given key version. */
export function formatManagedHashVersion(keyVersion: number): string {
  return keyVersion === 1 ? SCIM_MANAGED_HASH_ALGORITHM : `${SCIM_MANAGED_HASH_ALGORITHM}:k${keyVersion}`;
}

/** The key version a stored `hash_version` names, or `undefined` when it names no known format. */
export function parseManagedHashVersion(hashVersion: string): number | undefined {
  const match = HASH_VERSION_PATTERN.exec(hashVersion);
  if (!match) return undefined;
  const keyVersion = match[1] === undefined ? 1 : Number(match[1]);
  return Number.isSafeInteger(keyVersion) ? keyVersion : undefined;
}

/** A single secret is a ring of one at key version 1. Assumes the options passed validation. */
export function resolveCredentialHashKeys(options: SCIMManagedConnectionOptions): ResolvedCredentialHashKeys {
  if (options.credentialHashKeys === undefined) {
    return { currentVersion: 1, keys: new Map([[1, options.credentialHashSecret]]) };
  }
  const keys = new Map<number, string>();
  for (const [version, key] of Object.entries(options.credentialHashKeys.keys))
    keys.set(Number(version), key);
  return { currentVersion: options.credentialHashKeys.currentVersion, keys };
}

/** Why the credential hash options are unusable, or `undefined` when they are sound. */
export function credentialHashOptionsError(options: SCIMManagedConnectionOptions): string | undefined {
  if (typeof options !== 'object' || options === null) {
    return 'SCIM managedConnections must be an object.';
  }
  const { credentialHashSecret: secret, credentialHashKeys: ring } = options as {
    credentialHashSecret?: unknown;
    credentialHashKeys?: unknown;
  };
  if ((secret === undefined) === (ring === undefined)) {
    return 'SCIM managed connections require exactly one of credentialHashSecret and credentialHashKeys.';
  }
  if (ring === undefined) {
    return typeof secret === 'string' && secret.length >= MIN_KEY_LENGTH
      ? undefined
      : `SCIM managed credentialHashSecret must contain at least ${MIN_KEY_LENGTH} characters.`;
  }
  return keyRingError(ring);
}

function keyRingError(ring: unknown): string | undefined {
  if (typeof ring !== 'object' || ring === null) {
    return 'SCIM managed credentialHashKeys must be an object with currentVersion and keys.';
  }
  const { currentVersion, keys } = ring as Partial<SCIMCredentialHashKeyRing>;
  if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) {
    return 'SCIM managed credentialHashKeys.keys must be an object of keys by version.';
  }
  for (const [version, key] of Object.entries(keys)) {
    if (!KEY_VERSION_PATTERN.test(version) || !Number.isSafeInteger(Number(version))) {
      return 'SCIM managed credentialHashKeys.keys versions must be positive integers.';
    }
    if (typeof key !== 'string' || key.length < MIN_KEY_LENGTH) {
      return `SCIM managed credentialHashKeys.keys must each contain at least ${MIN_KEY_LENGTH} characters.`;
    }
  }
  if (
    typeof currentVersion !== 'number' ||
    !Number.isSafeInteger(currentVersion) ||
    currentVersion < 1 ||
    !Object.hasOwn(keys, String(currentVersion))
  ) {
    return 'SCIM managed credentialHashKeys.currentVersion must name a key in credentialHashKeys.keys.';
  }
  return undefined;
}

/** A token's HMAC-SHA-256 digest under the given key. */
export async function signManagedToken(key: string, token: string): Promise<string> {
  return await createHMAC('SHA-256', 'base64urlnopad').sign(key, token);
}

/** Whether a stored digest is the token's digest under the given key, compared in constant time. */
export async function verifyManagedTokenDigest(key: string, token: string, digest: string): Promise<boolean> {
  return await createHMAC('SHA-256', 'base64urlnopad').verify(key, token, digest);
}
