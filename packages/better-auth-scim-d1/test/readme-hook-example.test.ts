// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMProjection } from '../src/hook-types.ts';
import { createTestAuth, rows } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { bearer, connection, DOMAIN, GROUP_SCHEMA, PATCH_SCHEMA, USER_SCHEMA } from './support/projection.ts';

const TOKEN = 'readme-example-token';

/** The README's "Creating your own rows from a hook" example, with a Map standing in for the cache. */
function readmeProjection(cache: Map<string, string>): SCIMProjection {
  return {
    roles: {
      map: ({ source }) => [source.displayName === 'Admins' ? 'admin' : 'member'],
      exists: ({ role }) => role === 'admin' || role === 'member',
    },
    reconcileUser(state, { database, now, afterCommit }) {
      if (!state.profile) return [];
      const { email, displayName } = state.profile;
      const role = state.grants.some((grant) => grant.role === 'admin') ? 'admin' : 'member';
      afterCommit(() => {
        cache.delete(`${state.provisioningDomainId}:${email}`);
      });
      return [
        database
          .prepare(
            `INSERT INTO app_user (email, display_name, created_at) VALUES (?, ?, ?)
             ON CONFLICT (email) DO UPDATE SET display_name = excluded.display_name`,
          )
          .bind(email, displayName, now.toISOString()),
        database
          .prepare(
            `INSERT INTO app_membership (tenant_id, email, role, suspended, updated_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (tenant_id, email)
             DO UPDATE SET role = excluded.role, suspended = excluded.suspended, updated_at = excluded.updated_at`,
          )
          .bind(state.provisioningDomainId, email, role, state.active ? 0 : 1, now.toISOString()),
      ];
    },
  };
}

const membership = async () =>
  (await rows<{ role: string; suspended: number }>('app_membership')).map(({ role, suspended }) => ({
    role,
    suspended,
  }));

describe("the README's hook example", () => {
  it('creates, promotes and suspends its own rows in the SCIM batch, then clears the cache', async () => {
    const cache = new Map<string, string>();
    const key = `${DOMAIN}:grace@example.com`;
    const { api } = await createTestAuth({
      connections: [connection('workforce', TOKEN)],
      projection: readmeProjection(cache),
    });
    await testDatabase().batch([
      testDatabase().prepare(
        'CREATE TABLE app_user (email TEXT PRIMARY KEY, display_name TEXT NOT NULL, created_at TEXT NOT NULL)',
      ),
      testDatabase().prepare(
        'CREATE TABLE app_membership (tenant_id TEXT NOT NULL, email TEXT NOT NULL REFERENCES app_user (email), role TEXT NOT NULL, suspended INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (tenant_id, email))',
      ),
    ]);

    cache.set(key, 'stale');
    const user = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'Grace@example.com', displayName: 'Grace Hopper' },
      headers: bearer(TOKEN),
    });
    expect(await rows('app_user')).toMatchObject([
      { email: 'grace@example.com', display_name: 'Grace Hopper' },
    ]);
    expect(await membership()).toEqual([{ role: 'member', suspended: 0 }]);
    expect(cache.has(key)).toBe(false);

    await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Admins', members: [{ value: user.id }] },
      headers: bearer(TOKEN),
    });
    expect(await membership()).toEqual([{ role: 'admin', suspended: 0 }]);

    cache.set(key, 'stale');
    await api.patchSCIMUser({
      params: { userId: user.id },
      body: { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: false }] },
      headers: bearer(TOKEN),
    });
    expect(await membership()).toEqual([{ role: 'member', suspended: 1 }]);
    expect(cache.has(key)).toBe(false);
  });
});
