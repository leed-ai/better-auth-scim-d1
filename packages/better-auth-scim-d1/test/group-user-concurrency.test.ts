// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-user-concurrency.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMIdentity } from '../src/hook-types.ts';
import { createTestAuth } from './support/auth.ts';
import {
  GROUP_RACE_TOKEN,
  GROUP_SCHEMA,
  groupRaceHeaders as headers,
  PATCH_SCHEMA,
  USER_SCHEMA,
} from './support/group-race.ts';
import { persisted } from './support/persisted.ts';
import { at } from './support/scim-http.ts';

/** `identity.reconcileUser` runs while a User write decides; the armed callback commits once, there. */
async function createFixture() {
  let armed: (() => Promise<unknown>) | undefined;
  const identity: SCIMIdentity = {
    async reconcileUser() {
      const run = armed;
      armed = undefined;
      if (run) await run();
    },
  };
  const instance = await createTestAuth({
    connections: [
      { id: 'workforce', credentials: [{ type: 'bearer', id: GROUP_RACE_TOKEN, token: GROUP_RACE_TOKEN }] },
    ],
    identity,
  });
  return {
    ...instance,
    arm: (callback: () => Promise<unknown>) => {
      armed = callback;
    },
  };
}

describe('SCIM User deletion racing Group and source changes', () => {
  it('tombstones the source state committed before the deletion commits', async () => {
    const { api, arm } = await createFixture();
    const user = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'source-race@example.com', externalId: 'old-directory-id' },
      headers,
    });
    await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'source-race', members: [{ value: user.id }] },
      headers,
    });
    arm(
      async () =>
        await api.patchSCIMUser({
          params: { userId: user.id },
          body: {
            schemas: [PATCH_SCHEMA],
            Operations: [{ op: 'replace', path: 'externalId', value: 'new-directory-id' }],
          },
          headers,
        }),
    );
    await api.deleteSCIMUser({ params: { userId: user.id }, headers });
    const [betterAuthUser] = await persisted.users();
    expect(await persisted.scimTombstones()).toEqual([
      expect.objectContaining({ externalId: 'new-directory-id', userId: betterAuthUser?.['id'] }),
    ]);
    expect(await persisted.scimGroupMembers()).toEqual([]);
  });

  it('retries a new membership and updates every Group the deleted User belonged to', async () => {
    const { api, arm } = await createFixture();
    const user = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'membership-race@example.com' },
      headers,
    });
    const initialGroup = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'initial-membership', members: [{ value: user.id }] },
      headers,
    });
    const concurrentGroup = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'concurrent-membership' },
      headers,
    });
    arm(
      async () =>
        await api.patchSCIMGroup({
          params: { groupId: concurrentGroup.id },
          body: {
            schemas: [PATCH_SCHEMA],
            Operations: [{ op: 'add', path: 'members', value: [{ value: user.id }] }],
          },
          headers,
        }),
    );
    await api.deleteSCIMUser({ params: { userId: user.id }, headers });
    expect(await persisted.scimGroupMembers()).toEqual([]);
    const groups = await persisted.scimGroups();
    expect(groups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: initialGroup.id, revision: 1 }),
        expect.objectContaining({ id: concurrentGroup.id, revision: 2 }),
      ]),
    );
    const created = Date.parse(String(at(concurrentGroup, 'meta', 'created')));
    for (const group of groups) {
      const updatedAt = group['updatedAt'];
      expect(updatedAt instanceof Date && updatedAt.getTime() >= created).toBe(true);
    }
    expect(await persisted.guards()).toEqual([]);
  });
});
