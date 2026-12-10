// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-group-list-query.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { betterAuth } from 'better-auth';
import { describe, expect, it } from 'vite-plus/test';

import { scimD1 } from '../src/scim-d1.ts';
import { BASE_URL, SECRET } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { bearer, createGroupsInstance, GROUP_SCHEMA, USER_SCHEMA } from './support/groups.ts';

const headers = bearer('workforce');
const connections = [
  {
    id: 'workforce',
    credentials: [{ type: 'bearer' as const, id: 'workforce-token', token: 'workforce-token' }],
  },
];

/** A Better Auth instance whose plugin database records every SQL statement it prepares. */
function createCountingAuth() {
  const database = testDatabase();
  const prepared: string[] = [];
  const counting: D1Database = Object.assign(Object.create(database), {
    prepare: (query: string) => {
      prepared.push(query);
      return database.prepare(query);
    },
    batch: async (statements: D1PreparedStatement[]) => await database.batch(statements),
  });
  const auth = betterAuth({
    secret: SECRET,
    baseURL: BASE_URL,
    database,
    plugins: [scimD1({ database: counting, connections })],
  });
  return { api: auth.api, prepared };
}

describe('SCIM Group collection queries', () => {
  it('loads one page of Group memberships and Users in one query', async () => {
    await createGroupsInstance();
    const { api, prepared } = createCountingAuth();
    const ada = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers,
    });
    const grace = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'grace@example.com' },
      headers,
    });
    await api.createSCIMGroup({
      body: {
        schemas: [GROUP_SCHEMA],
        displayName: 'Engineering',
        members: [{ value: ada.id }, { value: grace.id }],
      },
      headers,
    });
    await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Research', members: [{ value: grace.id }] },
      headers,
    });
    prepared.length = 0;

    const page = await api.listSCIMGroups({ headers });

    expect(page.Resources).toHaveLength(2);
    expect(page.Resources.map((group) => group.members?.length)).toEqual([2, 1]);
    expect(prepared.filter((query) => query.includes('"scim_group_member"'))).toHaveLength(1);
    expect(prepared.filter((query) => /FROM "scim_user"/.test(query))).toHaveLength(0);
  });

  it('rejects an over-limit Group in a batched collection response', async () => {
    const { api } = await createGroupsInstance();
    const overLimitGroup = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Over limit' },
      headers,
    });
    await api.createSCIMGroup({ body: { schemas: [GROUP_SCHEMA], displayName: 'Within limit' }, headers });
    const now = new Date().toISOString();
    const database = testDatabase();
    const sequence = 'WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)';
    await database.batch([
      database
        .prepare(
          `${sequence} INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) SELECT 'bulk-' || i, 'Bulk', 'bulk-' || i || '@example.com', 0, ?1, ?1 FROM n`,
        )
        .bind(now),
      database
        .prepare(
          `${sequence} INSERT INTO scim_user (id, connection_id, provisioning_domain_id, user_id, user_name, user_name_key, primary_email, email_values, work_email_values, display_name, display_name_key, attributes, active, order_key, created_at, updated_at) SELECT 'scim-' || i, 'workforce', 'workforce', 'bulk-' || i, 'bulk-' || i, 'bulk-' || i, 'bulk-' || i || '@example.com', '||', '||', 'Bulk', 'bulk', '{}', 1, 'order-' || i, ?1, ?1 FROM n`,
        )
        .bind(now),
      database
        .prepare(
          `${sequence} INSERT INTO scim_group_member (group_id, scim_user_id, connection_id, created_at) SELECT ?1, 'scim-' || i, 'workforce', ?2 FROM n`,
        )
        .bind(overLimitGroup.id, now),
    ]);

    await expect(api.listSCIMGroups({ headers })).rejects.toMatchObject({
      statusCode: 500,
      body: expect.objectContaining({ status: '500' }),
    });
  });
});
