// SPDX-License-Identifier: MIT
import type { BetterAuthPlugin } from 'better-auth';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vite-plus/test';

import { SCIM_D1_PLUGIN_ID, scimD1 } from '../src/scim-d1.ts';

/** Whether the test Worker's environment (test/wrangler.jsonc) binds the D1 database. */
function hasDatabase(value: unknown): value is { readonly DB: D1Database } {
  return typeof value === 'object' && value !== null && 'DB' in value;
}

/** The test Worker's D1 binding. */
function testDatabase(): D1Database {
  if (!hasDatabase(env)) throw new Error('test/wrangler.jsonc must bind a D1 database as DB');
  return env.DB;
}

describe('scimD1', () => {
  it('is a Better Auth plugin registered under its id', () => {
    const plugin: BetterAuthPlugin = scimD1({ database: testDatabase() });
    expect(plugin.id).toBe(SCIM_D1_PLUGIN_ID);
  });

  it('keeps the D1 binding it was given, which answers queries', async () => {
    const database = testDatabase();
    expect(scimD1({ database }).options.database).toBe(database);
    expect(await database.prepare('SELECT 1 AS ok').first('ok')).toBe(1);
  });
});
