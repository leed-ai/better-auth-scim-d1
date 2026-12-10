// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-user-concurrency.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  authorization,
  CONNECTION_A,
  CONNECTION_B,
  createIdentityFixture,
  PATCH_SCHEMA,
  seedBetterAuthUser,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headersA = authorization('connection-a-token');
const headersB = authorization('connection-b-token');

describe('SCIM User concurrency', () => {
  it('retries concurrent first-time links to the same Better Auth User', async () => {
    let nested: (() => Promise<unknown>) | undefined;
    let resolutions = 0;
    const { api } = await createIdentityFixture({
      connections: [CONNECTION_A, CONNECTION_B],
      identity: {
        resolveUser() {
          resolutions += 1;
          return { action: 'link', userId: 'existing-user', profile: 'preserve' };
        },
        async reconcileUser() {
          const run = nested;
          nested = undefined;
          if (run) await run();
        },
      },
    });
    const existing = await seedBetterAuthUser({ id: 'existing-user', email: 'existing@example.com' });
    nested = async () =>
      await api.createSCIMUser({
        body: { schemas: [USER_SCHEMA], userName: 'second-link@example.com', externalId: 'second-link' },
        headers: headersB,
      });

    await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'first-link@example.com', externalId: 'first-link' },
      headers: headersA,
    });

    expect(resolutions).toBe(3);
    expect(await persisted.scimSubjects()).toHaveLength(1);
    expect(await persisted.scimUsers()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ connectionId: CONNECTION_A.id, userId: existing.id }),
        expect.objectContaining({ connectionId: CONNECTION_B.id, userId: existing.id }),
      ]),
    );
    expect(await persisted.guards()).toEqual([]);
  });

  it('retries PATCH against the source committed before its batch', async () => {
    let nested: (() => Promise<unknown>) | undefined;
    const { api } = await createIdentityFixture({
      identity: {
        async reconcileUser() {
          const run = nested;
          nested = undefined;
          if (run) await run();
        },
      },
    });
    const user = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'patch-race@example.com',
        displayName: 'Initial display name',
      },
      headers: headersA,
    });
    nested = async () =>
      await api.patchSCIMUser({
        params: { userId: user.id },
        body: { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: false }] },
        headers: headersA,
      });

    await api.patchSCIMUser({
      params: { userId: user.id },
      body: {
        schemas: [PATCH_SCHEMA],
        Operations: [{ op: 'replace', path: 'displayName', value: 'Committed display name' }],
      },
      headers: headersA,
    });

    expect(await api.getSCIMUser({ params: { userId: user.id }, headers: headersA })).toMatchObject({
      active: false,
      displayName: 'Committed display name',
    });
  });

  it('answers a conflict when every attempt is overtaken by a concurrent change', async () => {
    let competing = 0;
    let inside = false;
    const { api } = await createIdentityFixture({
      identity: {
        async reconcileUser(state) {
          if (competing === 0 || inside) return;
          competing -= 1;
          inside = true;
          await api.patchSCIMUser({
            params: { userId: state.sources[0]?.id ?? '' },
            body: {
              schemas: [PATCH_SCHEMA],
              Operations: [{ op: 'replace', path: 'title', value: `Overtaken ${competing}` }],
            },
            headers: headersA,
          });
          inside = false;
        },
      },
    });
    const user = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'overtaken@example.com' },
      headers: headersA,
    });
    competing = 3;
    await expect(
      api.patchSCIMUser({
        params: { userId: user.id },
        body: {
          schemas: [PATCH_SCHEMA],
          Operations: [{ op: 'replace', path: 'displayName', value: 'Never' }],
        },
        headers: headersA,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect((await persisted.scimUsers())[0]?.displayName).not.toBe('Never');
    expect(await persisted.guards()).toEqual([]);
  });
});
