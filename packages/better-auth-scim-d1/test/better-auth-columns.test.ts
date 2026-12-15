// SPDX-License-Identifier: MIT
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { beforeEach, describe, expect, it } from 'vite-plus/test';

import { betterAuthSessionTable, betterAuthUserTable, snakeCase } from '../src/better-auth-tables.ts';
import type { SCIMBetterAuthColumns } from '../src/configuration.ts';
import { scimD1 } from '../src/scim-d1.ts';
import { BASE_URL, SECRET } from './support/auth.ts';
import { emptyDatabase, migrateDatabase, testDatabase } from './support/database.ts';
import { authorization, CONNECTION_A, PATCH_SCHEMA, USER_SCHEMA } from './support/identity.ts';

const headers = authorization('connection-a-token');

/** Better Auth options whose fieldName mappings create every user and session column in snake_case. */
const SNAKE_CASE_TABLES = {
  secret: SECRET,
  baseURL: BASE_URL,
  user: { fields: { emailVerified: 'email_verified', createdAt: 'created_at', updatedAt: 'updated_at' } },
  session: {
    fields: {
      expiresAt: 'expires_at',
      ipAddress: 'ip_address',
      userAgent: 'user_agent',
      userId: 'user_id',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
} satisfies BetterAuthOptions;

/**
 * A host whose tables have snake_case columns while its Better Auth schema keeps the default field
 * names (a query-builder plugin renames them below Better Auth), so only the plugin option tells the
 * plugin the real column names.
 */
async function createSnakeCaseHost(betterAuthColumns: SCIMBetterAuthColumns) {
  const database = testDatabase();
  await migrateDatabase(SNAKE_CASE_TABLES);
  const auth = betterAuth({
    secret: SECRET,
    baseURL: BASE_URL,
    database,
    // Better Auth's own adapter here has no renaming plugin, so its schema check would see the
    // snake_case columns as missing; the plugin under test never goes through that adapter.
    advanced: { database: { validateSchema: false } },
    plugins: [scimD1({ database, connections: [CONNECTION_A], betterAuthColumns })],
  });
  return { auth, database, context: await auth.$context };
}

async function seedSnakeCaseSession(database: D1Database, userId: string, id: string): Promise<void> {
  const now = new Date();
  await database
    .prepare(
      'INSERT INTO "session" (id, expires_at, token, created_at, updated_at, user_id) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      id,
      new Date(now.getTime() + 3_600_000).toISOString(),
      `${id}-token`,
      now.toISOString(),
      now.toISOString(),
      userId,
    )
    .run();
}

describe('betterAuthColumns', () => {
  beforeEach(async () => emptyDatabase());

  it("provisions, updates and deactivates against snake_case columns with 'snake_case'", async () => {
    const { auth, database } = await createSnakeCaseHost('snake_case');
    const created = await auth.api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com', displayName: 'Ada' },
      headers,
    });
    const user = await database
      .prepare('SELECT id, email, name, email_verified, created_at FROM "user"')
      .first<{ id: string; email: string; name: string; email_verified: number; created_at: string }>();
    expect(user).toMatchObject({ email: 'ada@example.com', name: 'Ada', email_verified: 0 });
    if (!user) throw new Error('user missing');
    await database.prepare('UPDATE "user" SET email_verified = 1').run();
    await auth.api.patchSCIMUser({
      params: { userId: created.id },
      body: {
        schemas: [PATCH_SCHEMA],
        Operations: [
          { op: 'replace', path: 'emails', value: [{ value: 'ada@new.example.com', primary: true }] },
        ],
      },
      headers,
    });
    expect(await database.prepare('SELECT email, email_verified FROM "user"').first()).toEqual({
      email: 'ada@new.example.com',
      email_verified: 0,
    });
    await seedSnakeCaseSession(database, user.id, 'snake-session');
    await auth.api.patchSCIMUser({
      params: { userId: created.id },
      body: { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: false }] },
      headers,
    });
    expect(await database.prepare('SELECT id FROM "session"').all()).toMatchObject({ results: [] });
  });

  it('refuses a second user with the same email, found through the renamed columns', async () => {
    const { auth } = await createSnakeCaseHost('snake_case');
    await auth.api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'grace@example.com' },
      headers,
    });
    await expect(
      auth.api.createSCIMUser({
        body: {
          schemas: [USER_SCHEMA],
          userName: 'other',
          emails: [{ value: 'GRACE@example.com', primary: true }],
        },
        headers,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('maps every column, id included, through a function', async () => {
    const { context } = await createSnakeCaseHost('as-configured');
    const seen: string[] = [];
    const naming: SCIMBetterAuthColumns = ({ model, field, column }) => {
      seen.push(`${model}.${field}`);
      return `${model}_${column}`;
    };
    expect(betterAuthUserTable(context, naming).column('id')).toBe('user_id');
    expect(betterAuthUserTable(context, naming).column('emailVerified')).toBe('user_emailVerified');
    expect(betterAuthSessionTable(context, naming)?.column('userId')).toBe('session_userId');
    expect(seen).toEqual(['user.id', 'user.emailVerified', 'session.userId']);
    expect(betterAuthUserTable(context, 'snake_case').column('emailVerified')).toBe('email_verified');
    expect(betterAuthUserTable(context).column('emailVerified')).toBe('emailVerified');
  });

  it("writes snake_case the way Kysely's CamelCasePlugin does by default", () => {
    expect(
      ['emailVerified', 'userID', 'fooBAR', 'fooBarBAZqux', 'line1Name', 'a_B', 'id', 'ÄbcÖde'].map(
        snakeCase,
      ),
    ).toEqual([
      'email_verified',
      'user_id',
      'foo_bar',
      'foo_bar_bazqux',
      'line1_name',
      'a__b',
      'id',
      'äbc_öde',
    ]);
  });

  it('rejects an unknown naming', () => {
    expect(() =>
      // @ts-expect-error: not a naming the option accepts.
      scimD1({ database: testDatabase(), connections: [CONNECTION_A], betterAuthColumns: 'kebab-case' }),
    ).toThrow(/betterAuthColumns/);
  });
});
