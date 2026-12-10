// SPDX-License-Identifier: MIT
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { beforeEach, describe, expect, it } from 'vite-plus/test';

import {
  betterAuthSessionTable,
  betterAuthUserTable,
  findBetterAuthUser,
  planBetterAuthSessionDeletion,
  planBetterAuthUserInsert,
  planBetterAuthUserProfileUpdate,
} from '../src/better-auth-tables.ts';
import { RequestPlan } from '../src/request-plan.ts';
import { DEFAULT_SCIM_D1_TABLE_NAMES } from '../src/tables.ts';
import { emptyDatabase, migrateDatabase, testDatabase } from './support/database.ts';

const OPTIONS = {
  secret: 'a-test-secret-that-is-long-enough-to-pass',
  baseURL: 'https://scim.example.com',
  user: {
    modelName: 'member',
    fields: { email: 'email_address', emailVerified: 'email_verified', updatedAt: 'updated_at' },
    additionalFields: { tier: { type: 'string', defaultValue: 'free', required: false } },
  },
} satisfies BetterAuthOptions;

async function setUp() {
  const database = testDatabase();
  const auth = betterAuth({ ...OPTIONS, database });
  await migrateDatabase(OPTIONS, { betterAuthUser: { table: 'member' } });
  const context = await auth.$context;
  const store = { database, tables: DEFAULT_SCIM_D1_TABLE_NAMES };
  return { database, context, store };
}

describe('Better Auth tables', () => {
  beforeEach(async () => emptyDatabase());

  it('follows the configured model and field names', async () => {
    const { context } = await setUp();
    const users = betterAuthUserTable(context);
    expect(users.name).toBe('member');
    expect(users.column('email')).toBe('email_address');
    expect(users.column('name')).toBe('name');
    expect(betterAuthSessionTable(context)?.column('userId')).toBe('userId');
  });

  it('inserts a user Better Auth reads back, with its configured defaults', async () => {
    const { context, store, database } = await setUp();
    const plan = new RequestPlan(store);
    const created = await planBetterAuthUserInsert(plan, context, { email: 'Ada@Example.com', name: 'Ada' });
    await plan.commit();
    expect(created.email).toBe('ada@example.com');
    const user = await context.internalAdapter.findUserById(created.id);
    expect(user).toMatchObject({
      id: created.id,
      email: 'ada@example.com',
      name: 'Ada',
      emailVerified: false,
    });
    expect(user?.createdAt).toEqual(plan.now);
    expect(await database.prepare('SELECT tier FROM member').first('tier')).toBe('free');
    expect(await findBetterAuthUser(context, database, { email: 'ADA@example.com' })).toEqual(created);
  });

  it('updates the profile and clears emailVerified only when the email changes', async () => {
    const { context, store, database } = await setUp();
    const user = await context.internalAdapter.createUser(
      {
        email: 'grace@example.com',
        name: 'Grace',
        emailVerified: true,
      },
      { method: 'test' },
    );
    const rename = new RequestPlan(store);
    planBetterAuthUserProfileUpdate(rename, context, user, { email: 'grace@example.com', name: 'Grace H' });
    await rename.commit();
    expect(await context.internalAdapter.findUserById(user.id)).toMatchObject({
      name: 'Grace H',
      emailVerified: true,
    });
    const current = await findBetterAuthUser(context, database, { id: user.id });
    if (!current) throw new Error('user missing');
    const move = new RequestPlan(store);
    planBetterAuthUserProfileUpdate(move, context, current, {
      email: 'Grace@New.example.com',
      name: 'Grace H',
    });
    await move.commit();
    expect(await context.internalAdapter.findUserById(user.id)).toMatchObject({
      email: 'grace@new.example.com',
      emailVerified: false,
    });
    const moved = await findBetterAuthUser(context, database, { id: user.id });
    if (!moved) throw new Error('user missing');
    const unchanged = new RequestPlan(store);
    planBetterAuthUserProfileUpdate(unchanged, context, moved, {
      email: 'GRACE@new.example.com',
      name: 'Grace H',
    });
    expect(unchanged.size).toBe(0);
  });

  it('deletes every session the user has', async () => {
    const { context, store } = await setUp();
    const user = await context.internalAdapter.createUser(
      { email: 'linus@example.com', name: 'Linus' },
      { method: 'test' },
    );
    await context.internalAdapter.createSession(user.id);
    await context.internalAdapter.createSession(user.id);
    const plan = new RequestPlan(store);
    expect(planBetterAuthSessionDeletion(plan, context, user.id)).toBe(true);
    await plan.commit();
    expect(await context.internalAdapter.listSessions(user.id)).toEqual([]);
  });
});
