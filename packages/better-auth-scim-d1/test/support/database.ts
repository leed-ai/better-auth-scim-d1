// SPDX-License-Identifier: MIT
import type { BetterAuthOptions } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { env } from 'cloudflare:workers';

import { generateSCIMD1MigrationStatements, type SCIMD1MigrationOptions } from '../../src/migration.ts';

/** Whether the test Worker's environment (test/wrangler.jsonc) binds the D1 database. */
function hasDatabase(value: unknown): value is { readonly DB: D1Database } {
  return typeof value === 'object' && value !== null && 'DB' in value;
}

/** The test Worker's local D1 database. */
export function testDatabase(): D1Database {
  if (!hasDatabase(env)) throw new Error('test/wrangler.jsonc must bind a D1 database as DB');
  return env.DB;
}

/** Drops every table, children before parents, so a test starts from an empty database whatever ran before it. */
export async function emptyDatabase(database: D1Database = testDatabase()): Promise<void> {
  const { results } = await database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    )
    .all<{ name: string }>();
  let remaining = results.map(({ name }) => name);
  while (remaining.length > 0) {
    const referenced = new Set<string>();
    for (const table of remaining) {
      const { results: keys } = await database
        .prepare('SELECT "table" AS parent FROM pragma_foreign_key_list(?)')
        .bind(table)
        .all<{ parent: string }>();
      for (const { parent } of keys) if (parent !== table) referenced.add(parent);
    }
    const leaves = remaining.filter((table) => !referenced.has(table));
    if (leaves.length === 0) throw new Error(`Cannot order the drop of ${remaining.join(', ')}`);
    for (const table of leaves) await database.prepare(`DROP TABLE "${table.replaceAll('"', '""')}"`).run();
    remaining = remaining.filter((table) => referenced.has(table));
  }
}

/** Creates Better Auth's tables for these options, then the plugin's tables. */
export async function migrateDatabase(
  options: BetterAuthOptions,
  migration: SCIMD1MigrationOptions = {},
  database: D1Database = testDatabase(),
): Promise<void> {
  await (await getMigrations({ ...options, database })).runMigrations();
  await database.batch(generateSCIMD1MigrationStatements(migration).map((sql) => database.prepare(sql)));
}
