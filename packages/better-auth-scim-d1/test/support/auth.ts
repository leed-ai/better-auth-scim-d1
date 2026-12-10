// SPDX-License-Identifier: MIT
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from 'better-auth';

import type { SCIMOptions, SCIMScope } from '../../src/configuration.ts';
import { scimD1 } from '../../src/scim-d1.ts';
import { connectionProbePlugin } from './connection-probe.ts';
import { emptyDatabase, migrateDatabase, testDatabase } from './database.ts';

export const BASE_URL = 'https://scim.example.com';
export const SECRET = 'a-test-secret-that-is-long-enough-to-pass';
export const HASH_SECRET = 'managed-test-secret-at-least-32-characters';
export const ALL_SCOPES = [
  'scim.users.read',
  'scim.users.write',
  'scim.groups.read',
  'scim.groups.write',
] as const satisfies readonly SCIMScope[];

/** Plugin options without the database, which the harness supplies. */
export type TestSCIMOptions = Omit<SCIMOptions, 'database'>;

/**
 * A Better Auth instance with the plugin on the test Worker's D1 database, emptied and migrated
 * first. `request` sends a request through Better Auth's handler, as an HTTP client would.
 */
export async function createTestAuth(
  scim: TestSCIMOptions,
  extra: {
    readonly options?: Partial<BetterAuthOptions>;
    readonly plugins?: readonly BetterAuthPlugin[];
    /** Adds the connection probe endpoints (see connection-probe.ts). */
    readonly probe?: boolean;
  } = {},
) {
  const database = testDatabase();
  await emptyDatabase(database);
  const options = {
    secret: SECRET,
    baseURL: BASE_URL,
    database,
    ...extra.options,
    plugins: [
      scimD1({ database, ...scim }),
      ...(extra.probe === true ? [connectionProbePlugin({ database, ...scim })] : []),
      ...(extra.plugins ?? []),
    ],
  } satisfies BetterAuthOptions;
  const auth = betterAuth(options);
  await migrateDatabase(options);
  const context = await auth.$context;
  const request = async (path: string, init: RequestInit = {}): Promise<Response> =>
    await auth.handler(new Request(`${BASE_URL}/api/auth${path}`, init));
  /** Sends a request for an absolute URL through Better Auth's handler, standing in for an HTTP listener. */
  const fetch = async (url: string | URL, init: RequestInit = {}): Promise<Response> =>
    await auth.handler(new Request(url, init));
  return { auth, api: auth.api, context, database, request, fetch, baseURL: BASE_URL };
}

/** SCIM request headers carrying a bearer token. */
export function scimHeaders(token: string): Record<string, string> {
  return {
    accept: 'application/scim+json',
    authorization: `Bearer ${token}`,
    'content-type': 'application/scim+json',
  };
}

/** Every row of a table, for assertions about what a request stored. */
export async function rows<Row = Record<string, unknown>>(
  table: string,
  database = testDatabase(),
): Promise<Row[]> {
  const { results } = await database.prepare(`SELECT * FROM "${table}"`).all<Row>();
  return results;
}
