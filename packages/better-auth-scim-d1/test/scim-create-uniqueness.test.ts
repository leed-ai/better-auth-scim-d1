// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-create-uniqueness.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMIdentity } from '../src/hook-types.ts';
import {
  authorization,
  createIdentityFixture,
  expectSCIMError,
  PATCH_SCHEMA,
  seedBetterAuthUser,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headers = authorization('connection-a-token');

/**
 * A concurrent commit, injected once between a request's reads and its batch: `identity.reconcileUser`
 * runs while the request is deciding, so whatever the armed callback commits lands after the request
 * read and before it writes, as a competing request would.
 */
function createRace() {
  let armed: (() => Promise<unknown>) | undefined;
  const identity: SCIMIdentity = {
    async reconcileUser() {
      const run = armed;
      armed = undefined;
      if (run) await run();
    },
  };
  return {
    identity,
    arm(callback: () => Promise<unknown>) {
      armed = callback;
    },
  };
}

const replaceEmailsWith = (email: string) => ({
  schemas: [PATCH_SCHEMA],
  Operations: [{ op: 'replace', path: 'emails', value: [{ value: email, primary: true }] }],
});

describe('SCIM resource create uniqueness races', () => {
  it('normalizes a concurrent User userName commit to SCIM uniqueness', async () => {
    const race = createRace();
    const { api } = await createIdentityFixture({ identity: race.identity });
    race.arm(
      async () =>
        await api.createSCIMUser({ body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' }, headers }),
    );
    await expectSCIMError(
      api.createSCIMUser({ body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' }, headers }),
      409,
      'uniqueness',
    );
    expect(await persisted.users()).toHaveLength(1);
    expect(await persisted.scimUsers()).toHaveLength(1);
    expect(await persisted.scimSubjects()).toHaveLength(1);
    expect(await persisted.guards()).toEqual([]);
  });

  it('normalizes a concurrent userName commit during inactive User reprovisioning', async () => {
    const race = createRace();
    const { api } = await createIdentityFixture({ identity: race.identity });
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com', externalId: 'directory-subject' },
      headers,
    });
    await api.patchSCIMUser({
      params: { userId: created.id },
      body: { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: false }] },
      headers,
    });
    race.arm(
      async () =>
        await api.createSCIMUser({
          body: { schemas: [USER_SCHEMA], userName: 'grace@example.com' },
          headers,
        }),
    );
    const body = await expectSCIMError(
      api.createSCIMUser({
        body: { schemas: [USER_SCHEMA], userName: 'grace@example.com', externalId: 'directory-subject' },
        headers,
      }),
      409,
      'uniqueness',
    );
    expect(body['detail']).toBe('SCIM User userName already exists');
    expect((await persisted.scimUsers()).find((user) => user.id === created.id)).toMatchObject({
      active: false,
      userName: 'ada@example.com',
    });
  });

  it('normalizes a concurrent userName commit during User replacement', async () => {
    const race = createRace();
    const { api } = await createIdentityFixture({ identity: race.identity });
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers,
    });
    race.arm(
      async () =>
        await api.createSCIMUser({
          body: { schemas: [USER_SCHEMA], userName: 'grace@example.com' },
          headers,
        }),
    );
    await expectSCIMError(
      api.replaceSCIMUser({
        params: { userId: created.id },
        body: { schemas: [USER_SCHEMA], userName: 'grace@example.com' },
        headers,
      }),
      409,
      'uniqueness',
    );
    expect((await persisted.scimUsers()).find((user) => user.id === created.id)?.userName).toBe(
      'ada@example.com',
    );
  });

  it('normalizes a concurrent userName commit during User PATCH', async () => {
    const race = createRace();
    const { api } = await createIdentityFixture({ identity: race.identity });
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers,
    });
    race.arm(
      async () =>
        await api.createSCIMUser({
          body: { schemas: [USER_SCHEMA], userName: 'grace@example.com' },
          headers,
        }),
    );
    await expectSCIMError(
      api.patchSCIMUser({
        params: { userId: created.id },
        body: {
          schemas: [PATCH_SCHEMA],
          Operations: [{ op: 'replace', path: 'userName', value: 'grace@example.com' }],
        },
        headers,
      }),
      409,
      'uniqueness',
    );
    expect(await persisted.scimUsers()).toHaveLength(2);
  });

  it('normalizes a concurrent managed email commit during User PATCH', async () => {
    const race = createRace();
    const { api } = await createIdentityFixture({ identity: race.identity });
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers,
    });
    race.arm(async () => await seedBetterAuthUser({ id: 'concurrent-user', email: 'grace@example.com' }));
    const body = await expectSCIMError(
      api.patchSCIMUser({
        params: { userId: created.id },
        body: replaceEmailsWith('grace@example.com'),
        headers,
      }),
      409,
      'uniqueness',
    );
    expect(body['detail']).toBe('A Better Auth User already uses this email');
    expect((await persisted.scimUsers())[0]?.primaryEmail).toBe('ada@example.com');
  });

  it('does not report uniqueness when the source does not manage the email', async () => {
    const { api } = await createIdentityFixture({
      identity: { resolveUser: () => ({ action: 'link', userId: 'existing-user', profile: 'preserve' }) },
    });
    await seedBetterAuthUser({ id: 'existing-user', email: 'ada@example.com' });
    await seedBetterAuthUser({ id: 'other-user', email: 'grace@example.com' });
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers,
    });
    const patched = await api.patchSCIMUser({
      params: { userId: created.id },
      body: replaceEmailsWith('grace@example.com'),
      headers,
    });
    expect(patched.emails).toEqual([expect.objectContaining({ value: 'grace@example.com' })]);
    expect(
      (await persisted.users())
        .map((user) => String(user['email']))
        .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(['ada@example.com', 'grace@example.com']);
  });
});
