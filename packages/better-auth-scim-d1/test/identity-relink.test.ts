// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMIdentityResolutionInput } from '../src/hook-types.ts';
import { authorization, createIdentityFixture, expectSCIMError, USER_SCHEMA } from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headers = authorization('connection-a-token');
const body = (userName: string) => ({ schemas: [USER_SCHEMA], userName, externalId: 'directory-42' });

/** A fixture whose resolveUser records each call and refuses relinks while `refuseRelinks` is set. */
async function createRelinkFixture() {
  const calls: SCIMIdentityResolutionInput[] = [];
  const committed: string[] = [];
  const state = { refuseRelinks: false };
  const instance = await createIdentityFixture({
    identity: {
      resolveUser(input, { afterCommit }) {
        calls.push(input);
        afterCommit(() => {
          committed.push(input.resource.userName);
        });
        if (input.relink && state.refuseRelinks) {
          return { action: 'reject', detail: 'This person may no longer be provisioned' };
        }
        return { action: 'create' };
      },
    },
  });
  return { ...instance, calls, committed, state };
}

describe('relinking a re-created SCIM User by externalId', () => {
  it('asks resolveUser with relink set, then relinks the same Better Auth user', async () => {
    const { api, calls, committed } = await createRelinkFixture();
    const first = await api.createSCIMUser({ body: body('ada@example.com'), headers });
    const [original] = await persisted.scimUsers();
    await api.deleteSCIMUser({ params: { userId: first.id }, headers });
    expect(await persisted.scimTombstones()).toHaveLength(1);

    await api.createSCIMUser({ body: body('ada.l@example.com'), headers });
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toHaveProperty('relink');
    expect(calls[1]).toMatchObject({
      connectionId: 'workforce-a',
      relink: { userId: original?.userId, profile: 'manage' },
      resource: { userName: 'ada.l@example.com', externalId: 'directory-42' },
    });
    expect((await persisted.scimUsers())[0]?.userId).toBe(original?.userId);
    expect(await persisted.users()).toHaveLength(1);
    expect(await persisted.scimTombstones()).toEqual([]);
    expect(committed).toEqual(['ada@example.com', 'ada.l@example.com']);
  });

  it('refuses a relink resolveUser rejects, leaving the tombstone and every table as they were', async () => {
    const { api, state, committed } = await createRelinkFixture();
    const first = await api.createSCIMUser({ body: body('grace@example.com'), headers });
    await api.deleteSCIMUser({ params: { userId: first.id }, headers });
    const before = {
      users: await persisted.users(),
      scimUsers: await persisted.scimUsers(),
      tombstones: await persisted.scimTombstones(),
      subjects: await persisted.scimSubjects(),
    };
    state.refuseRelinks = true;
    const error = await expectSCIMError(
      api.createSCIMUser({ body: body('grace@example.com'), headers }),
      403,
    );
    expect(error['detail']).toBe('This person may no longer be provisioned');
    expect({
      users: await persisted.users(),
      scimUsers: await persisted.scimUsers(),
      tombstones: await persisted.scimTombstones(),
      subjects: await persisted.scimSubjects(),
    }).toEqual(before);
    expect(committed).toEqual(['grace@example.com']);
  });
});
