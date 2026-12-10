// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from 'vite-plus/test';

import { RequestPlan, SCIMConstraintError, SCIMStaleReadError } from '../src/request-plan.ts';
import { DEFAULT_SCIM_D1_TABLE_NAMES } from '../src/tables.ts';
import { emptyDatabase, migrateDatabase, testDatabase } from './support/database.ts';

const BETTER_AUTH = {
  secret: 'a-test-secret-that-is-long-enough-to-pass',
  baseURL: 'https://scim.example.com',
};

const store = () => ({ database: testDatabase(), tables: DEFAULT_SCIM_D1_TABLE_NAMES });

async function count(table: string): Promise<number> {
  const row = await testDatabase().prepare(`SELECT COUNT(*) AS n FROM "${table}"`).first<{ n: number }>();
  return row?.n ?? 0;
}

function insertConnection(plan: RequestPlan, id: string, revision = 0): void {
  plan.add(
    plan.prepare(
      'INSERT INTO scim_connection (id, provisioning_domain_id, revision, created_at) VALUES (?, ?, ?, ?)',
      id,
      'domain',
      revision,
      plan.timestamp,
    ),
  );
}

describe('RequestPlan', () => {
  beforeEach(async () => {
    await emptyDatabase();
    await migrateDatabase(BETTER_AUTH);
  });

  it('commits every statement in one batch and leaves no guard rows', async () => {
    const plan = new RequestPlan(store());
    insertConnection(plan, 'a');
    plan.expect('EXISTS (SELECT 1 FROM scim_connection WHERE id = ?)', 'a');
    insertConnection(plan, 'b');
    expect(await plan.commit()).toHaveLength(4);
    expect(await count('scim_connection')).toBe(2);
    expect(await count('scim_request_guard')).toBe(0);
  });

  it('rolls back every earlier statement when an assertion fails', async () => {
    const plan = new RequestPlan(store());
    insertConnection(plan, 'a');
    plan.expect('(SELECT revision FROM scim_connection WHERE id = ?) = ?', 'a', 7);
    insertConnection(plan, 'b');
    await expect(plan.commit()).rejects.toBeInstanceOf(SCIMStaleReadError);
    expect(await count('scim_connection')).toBe(0);
    expect(await count('scim_request_guard')).toBe(0);
  });

  it('sees the state written by its own earlier statements', async () => {
    const seed = new RequestPlan(store());
    insertConnection(seed, 'a', 3);
    await seed.commit();
    const plan = new RequestPlan(store());
    plan.expect('(SELECT revision FROM scim_connection WHERE id = ?) = ?', 'a', 3);
    plan.add(plan.prepare('UPDATE scim_connection SET revision = revision + 1 WHERE id = ?', 'a'));
    plan.expect('(SELECT revision FROM scim_connection WHERE id = ?) = ?', 'a', 4);
    await plan.commit();
    expect(await testDatabase().prepare('SELECT revision FROM scim_connection').first('revision')).toBe(4);
  });

  it('reports a unique constraint failure and writes nothing', async () => {
    const plan = new RequestPlan(store());
    insertConnection(plan, 'a');
    insertConnection(plan, 'a');
    const error: unknown = await plan.commit().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SCIMConstraintError);
    expect(error instanceof SCIMConstraintError && error.kind).toBe('unique');
    expect(await count('scim_connection')).toBe(0);
  });

  it('reports a foreign key failure and writes nothing', async () => {
    const plan = new RequestPlan(store());
    insertConnection(plan, 'a');
    plan.add(
      plan.prepare(
        'INSERT INTO scim_subject (user_id, revision, created_at, updated_at) VALUES (?, 1, ?, ?)',
        'no-such-user',
        plan.timestamp,
        plan.timestamp,
      ),
    );
    const error: unknown = await plan.commit().catch((caught: unknown) => caught);
    expect(error instanceof SCIMConstraintError && error.kind).toBe('foreign-key');
    expect(await count('scim_connection')).toBe(0);
  });

  it('passes other database errors through unchanged', async () => {
    const plan = new RequestPlan(store());
    plan.add(plan.prepare('SELECT * FROM no_such_table'));
    const error: unknown = await plan.commit().catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(SCIMConstraintError);
    expect(error).not.toBeInstanceOf(SCIMStaleReadError);
  });

  it('commits once, and an empty plan sends nothing', async () => {
    const plan = new RequestPlan(store());
    expect(await plan.commit()).toEqual([]);
    await expect(plan.commit()).rejects.toThrow(/commits once/);
  });

  it('stamps every write with the instant it decided at', () => {
    const now = new Date('2026-01-02T03:04:05.000Z');
    expect(new RequestPlan(store(), now).timestamp).toBe('2026-01-02T03:04:05.000Z');
  });
});
