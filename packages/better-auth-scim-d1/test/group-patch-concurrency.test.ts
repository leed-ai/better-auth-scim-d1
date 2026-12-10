// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-group-patch-delta.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { testDatabase } from './support/database.ts';
import { createGroupFixture, memberIdsOf } from './support/group-fixture.ts';
import { persisted } from './support/persisted.ts';

function createDeferred() {
  const resolvers: (() => void)[] = [];
  const promise = new Promise<void>((resolvePromise) => {
    resolvers.push(resolvePromise);
  });
  return { promise, resolve: () => resolvers.forEach((resolve) => resolve()) };
}

/** Commits a competing change to a row, as another request would between this one's reads and its batch. */
async function bumpRevision(table: 'scim_group' | 'scim_subject', key: 'id' | 'user_id', value: string) {
  await testDatabase()
    .prepare(`UPDATE ${table} SET revision = revision + 1 WHERE ${key} = ?`)
    .bind(value)
    .run();
}

describe('SCIM Group membership concurrency', () => {
  it('converges on the complete role projection when membership changes race', async () => {
    const secondCallbackStarted = createDeferred();
    let concurrentPhase = false;
    let callbackCount = 0;
    const fixture = await createGroupFixture({
      projection: {
        roles: { map: ({ source }) => [`role:${source.displayName}`], exists: () => true },
        async reconcileUser(state, context) {
          if (!concurrentPhase) return undefined;
          callbackCount += 1;
          if (callbackCount === 1) await secondCallbackStarted.promise;
          else secondCallbackStarted.resolve();
          const roles = state.grants.map((grant) => grant.role).toSorted((a, b) => a.localeCompare(b));
          return [
            context.database.prepare('INSERT INTO projection_log (roles) VALUES (?)').bind(roles.join(',')),
          ];
        },
      },
    });
    await testDatabase()
      .prepare('CREATE TABLE projection_log (sequence INTEGER PRIMARY KEY, roles TEXT NOT NULL)')
      .run();
    const user = await fixture.createUser('concurrent@example.com');
    const engineering = await fixture.createGroup('engineering');
    const finance = await fixture.createGroup('finance');
    concurrentPhase = true;

    await Promise.all([
      fixture.patchMembers(engineering.id, 'add', [user.id]),
      fixture.patchMembers(finance.id, 'add', [user.id]),
    ]);

    const log = await testDatabase()
      .prepare('SELECT roles FROM projection_log ORDER BY sequence')
      .all<{ roles: string }>();
    expect(callbackCount).toBeGreaterThanOrEqual(3);
    expect(log.results.at(-1)?.roles).toBe('role:engineering,role:finance');
    expect(
      (await persisted.scimGrants())
        .map((grant) => String(grant['role']))
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['role:engineering', 'role:finance']);
  });

  it.each(['group', 'subject'] as const)(
    're-decides a membership change when the %s changed before its batch committed',
    async (changed) => {
      let calls = 0;
      let armed = false;
      const fixture = await createGroupFixture({
        projection: {
          async reconcileUser(state) {
            if (!armed) return undefined;
            calls += 1;
            if (calls === 1) {
              if (changed === 'subject') await bumpRevision('scim_subject', 'user_id', state.userId);
              else await bumpRevision('scim_group', 'id', groupId);
            }
            return undefined;
          },
        },
      });
      const user = await fixture.createUser('lock-order@example.com');
      const group = await fixture.createGroup('lock-order', [user.id]);
      const groupId = group.id;
      armed = true;

      await fixture.patchMembers(group.id, 'remove', [user.id]);

      expect(calls).toBe(2);
      expect(await memberIdsOf(group.id)).toEqual([]);
      expect(await persisted.guards()).toEqual([]);
    },
  );

  it('re-decides a User delete when one of its Groups changed before its batch committed', async () => {
    let calls = 0;
    let armed = false;
    let groupId = '';
    const fixture = await createGroupFixture({
      identity: {
        async reconcileUser() {
          if (!armed) return undefined;
          calls += 1;
          if (calls === 1) await bumpRevision('scim_group', 'id', groupId);
          return undefined;
        },
      },
    });
    const user = await fixture.createUser('delete-lock-order@example.com');
    groupId = (await fixture.createGroup('delete-lock-order', [user.id])).id;
    const before = (await persisted.scimGroups())[0];
    armed = true;

    await fixture.api.deleteSCIMUser({ params: { userId: user.id }, headers: fixture.headers });

    expect(calls).toBe(2);
    expect(await memberIdsOf(groupId)).toEqual([]);
    const after = (await persisted.scimGroups())[0];
    expect(after?.['revision']).toBe(Number(before?.['revision']) + 2);
    expect(await persisted.guards()).toEqual([]);
  });
});
