// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from 'vite-plus/test';

import shipped from '../migrations/0001_scim_d1.sql?raw';
import shippedPending from '../migrations/0002_scim_d1_projection_pending.sql?raw';
import {
  generateSCIMD1Migration,
  generateSCIMD1Migrations,
  generateSCIMD1MigrationStatements,
} from '../src/migration.ts';
import { DEFAULT_SCIM_D1_TABLE_NAMES, resolveSCIMD1TableNames } from '../src/tables.ts';
import { emptyDatabase, migrateDatabase, testDatabase } from './support/database.ts';

const BETTER_AUTH = {
  secret: 'a-test-secret-that-is-long-enough-to-pass',
  baseURL: 'https://scim.example.com',
};

const BETTER_AUTH_TABLES = new Set(['user', 'session', 'account', 'verification', 'account_holder']);

async function tableNames(database: D1Database): Promise<string[]> {
  const { results } = await database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
    )
    .all<{ name: string }>();
  return results.map(({ name }) => name).filter((name) => !BETTER_AUTH_TABLES.has(name));
}

async function uniqueIndexColumns(database: D1Database, table: string): Promise<string[]> {
  const { results: indexes } = await database
    .prepare('SELECT name, "unique" AS isUnique FROM pragma_index_list(?)')
    .bind(table)
    .all<{ name: string; isUnique: number }>();
  const columns: string[] = [];
  for (const index of indexes.filter(({ isUnique }) => isUnique === 1)) {
    const { results } = await database
      .prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno')
      .bind(index.name)
      .all<{ name: string }>();
    columns.push(results.map(({ name }) => name).join('+'));
  }
  return columns.toSorted((a, b) => a.localeCompare(b));
}

describe('the shipped migration', () => {
  beforeEach(async () => emptyDatabase());

  it('is the generator output for the default table names, one file per schema change', () => {
    const files = generateSCIMD1Migrations();
    expect(files.map((file) => file.name)).toEqual(['0001_scim_d1', '0002_scim_d1_projection_pending']);
    expect(shipped).toBe(files[0]?.sql);
    expect(shippedPending).toBe(files[1]?.sql);
  });

  it('upgrades a database created from the first file alone', async () => {
    const database = testDatabase();
    await migrateDatabase(BETTER_AUTH);
    await database.prepare('DROP TABLE scim_projection_pending').run();
    const [, pending] = generateSCIMD1Migrations();
    await database.batch((pending?.statements ?? []).map((sql) => database.prepare(sql)));
    expect(await tableNames(database)).toEqual(
      Object.values(DEFAULT_SCIM_D1_TABLE_NAMES).toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it('creates every table after Better Auth has created its own', async () => {
    const database = testDatabase();
    await migrateDatabase(BETTER_AUTH);
    expect(await tableNames(database)).toEqual(
      Object.values(DEFAULT_SCIM_D1_TABLE_NAMES).toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it('enforces the uniqueness concurrency control relies on', async () => {
    const database = testDatabase();
    await migrateDatabase(BETTER_AUTH);
    expect(await uniqueIndexColumns(database, 'scim_user')).toEqual([
      'connection_id+external_id',
      'connection_id+user_id',
      'connection_id+user_name_key',
      'id',
      'order_key',
    ]);
    expect(await uniqueIndexColumns(database, 'scim_group')).toEqual([
      'connection_id+display_name_key',
      'connection_id+external_id',
      'id',
      'order_key',
    ]);
    expect(await uniqueIndexColumns(database, 'scim_group_member')).toEqual(['group_id+scim_user_id']);
    expect(await uniqueIndexColumns(database, 'scim_managed_credential')).toEqual(['active_slot_key', 'id']);
  });
});

describe('generateSCIMD1Migration', () => {
  beforeEach(async () => emptyDatabase());

  it('uses custom table names and a custom Better Auth user table', async () => {
    const database = testDatabase();
    const statements = generateSCIMD1MigrationStatements({
      tables: { user: 'directory_user', group: 'directory_group' },
      betterAuthUser: { table: 'account_holder' },
    });
    expect(statements.join('\n')).toContain('REFERENCES "account_holder" ("id")');
    await migrateDatabase(
      { ...BETTER_AUTH, user: { modelName: 'account_holder' } },
      {
        tables: { user: 'directory_user', group: 'directory_group' },
        betterAuthUser: { table: 'account_holder' },
      },
    );
    expect(await tableNames(database)).toContain('directory_user');
    expect(await tableNames(database)).toContain('directory_group');
    expect(await tableNames(database)).not.toContain('scim_user');
  });

  it('is the complete schema in one file, starting with a comment naming the package', () => {
    const lines = generateSCIMD1Migration().trimEnd().split('\n');
    expect(lines[0]).toMatch(/^-- .*@leed-ai\/better-auth-scim-d1/);
    expect(lines.filter((line) => !line.startsWith('--'))).toEqual(generateSCIMD1MigrationStatements());
  });
});

describe('resolveSCIMD1TableNames', () => {
  it('fills in defaults', () => {
    expect(resolveSCIMD1TableNames({ user: 'people' })).toEqual({
      ...DEFAULT_SCIM_D1_TABLE_NAMES,
      user: 'people',
    });
  });

  it.each(['', 'has space', 'semi;colon', '1leading_digit', 'x"y'])('rejects %j', (name) => {
    expect(() => resolveSCIMD1TableNames({ user: name })).toThrow(/plain SQL identifier/);
  });

  it('rejects two roles sharing one table', () => {
    expect(() => resolveSCIMD1TableNames({ user: 'scim_group' })).toThrow(/used twice/);
  });
});
