// SPDX-License-Identifier: MIT
import { parseManagedHashVersion } from './credential-hash-keys.ts';
import { quoteIdentifier as q, resolveSCIMD1TableNames, type SCIMD1TableNames } from './tables.ts';

/** How many credentials that can still authenticate have a digest made with one key version. */
export interface SCIMManagedCredentialKeyVersionCount {
  keyVersion: number;
  credentials: number;
}

/** Where the managed credentials are stored: the plugin's `database` and `tables` options. */
export interface SCIMManagedCredentialKeyVersionSource {
  database: D1Database;
  tables?: Partial<SCIMD1TableNames>;
}

/**
 * Counts the active, unexpired managed credentials by the key version their digest was made with,
 * in ascending key version order; versions no such credential uses are absent. A key version may
 * be removed from the ring once it is absent here: revoked, expired and decommissioned credentials
 * never authenticate, so their digests do not hold a key. Digests in a format this version of the
 * plugin does not know are not counted.
 */
export async function countSCIMManagedCredentialKeyVersions(
  source: SCIMManagedCredentialKeyVersionSource,
): Promise<SCIMManagedCredentialKeyVersionCount[]> {
  const table = q(resolveSCIMD1TableNames(source.tables).managedCredential);
  const { results } = await source.database
    .prepare(
      `SELECT hash_version, COUNT(*) AS credentials FROM ${table} WHERE status = 'active' AND expires_at > ? GROUP BY hash_version`,
    )
    .bind(new Date().toISOString())
    .all<{ hash_version: string; credentials: number }>();
  const counts = new Map<number, number>();
  for (const row of results) {
    const keyVersion = parseManagedHashVersion(row.hash_version);
    if (keyVersion !== undefined) counts.set(keyVersion, (counts.get(keyVersion) ?? 0) + row.credentials);
  }
  return [...counts]
    .toSorted(([left], [right]) => left - right)
    .map(([keyVersion, credentials]) => ({ keyVersion, credentials }));
}
