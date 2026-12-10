// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMIdentityState, SCIMProjectedUserState } from '../src/hook-types.ts';
import type { TestSCIMOptions } from './support/auth.ts';
import { createTestAuth, rows } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { bearer, connection, GROUP_SCHEMA, PATCH_SCHEMA, USER_SCHEMA } from './support/projection.ts';

const TOKEN = 'hook-profile-token';

const ADA = {
  schemas: [USER_SCHEMA],
  userName: 'ada@example.com',
  externalId: 'ada-external',
  displayName: 'Ada Lovelace',
  name: { givenName: 'Ada', familyName: 'Lovelace', formatted: 'Ada King Lovelace' },
  emails: [{ value: 'Ada.Lovelace@example.com', type: 'work', primary: true }],
  active: true,
};

/** A test instance that records every state the reconcile hooks receive and what Better Auth logs. */
async function createRecordingAuth(scim: Omit<TestSCIMOptions, 'connections'> = {}) {
  const identities: SCIMIdentityState[] = [];
  const projections: SCIMProjectedUserState[] = [];
  const logged: string[] = [];
  const instance = await createTestAuth(
    {
      connections: [connection('workforce', TOKEN)],
      identity: { reconcileUser: (state) => void identities.push(state) },
      projection: { reconcileUser: (state) => void projections.push(state) },
      ...scim,
    },
    { options: { logger: { level: 'error', log: (_level, message) => void logged.push(message) } } },
  );
  const create = async (body: Record<string, unknown> = ADA) =>
    await instance.api.createSCIMUser({ body: { ...ADA, ...body }, headers: bearer(TOKEN) });
  const patch = async (userId: string, Operations: Record<string, unknown>[]) =>
    await instance.api.patchSCIMUser({
      params: { userId },
      body: { schemas: [PATCH_SCHEMA], Operations },
      headers: bearer(TOKEN),
    });
  return { ...instance, identities, projections, logged, create, patch };
}

const ADA_PROFILE = {
  connectionId: 'workforce',
  userName: 'ada@example.com',
  email: 'ada.lovelace@example.com',
  name: { givenName: 'Ada', familyName: 'Lovelace', formatted: 'Ada King Lovelace' },
  displayName: 'Ada Lovelace',
  externalId: 'ada-external',
  active: true,
};

describe('the profile reconcile hooks receive', () => {
  it('is the SCIM User as the create wrote it, with isNewUser', async () => {
    const auth = await createRecordingAuth();
    const user = await auth.create();
    const expected = { ...ADA_PROFILE, scimUserId: user.id };
    expect(auth.identities.at(-1)).toMatchObject({ isNewUser: true, profile: expected });
    expect(auth.projections.at(-1)).toMatchObject({ isNewUser: true, profile: expected });
  });

  it('follows changes, deactivation and deletion, and is false for isNewUser afterwards', async () => {
    const auth = await createRecordingAuth();
    const user = await auth.create();
    await auth.patch(user.id, [{ op: 'replace', path: 'name.givenName', value: 'Augusta' }]);
    expect(auth.projections.at(-1)).toMatchObject({
      isNewUser: false,
      profile: { name: { givenName: 'Augusta', familyName: 'Lovelace' } },
    });
    await auth.patch(user.id, [{ op: 'replace', path: 'active', value: false }]);
    expect(auth.projections.at(-1)).toMatchObject({ active: false, profile: { active: false } });
    await auth.patch(user.id, [{ op: 'replace', path: 'active', value: true }]);
    await auth.api.deleteSCIMUser({ params: { userId: user.id }, headers: bearer(TOKEN) });
    expect(auth.projections.at(-1)).toMatchObject({
      active: false,
      sources: [],
      profile: { scimUserId: user.id, email: 'ada.lovelace@example.com', active: false },
    });
    expect(auth.identities.at(-1)).toMatchObject({ active: false, profile: { active: false } });
  });

  it('is the stored SCIM User when a Group change calls the projection', async () => {
    const auth = await createRecordingAuth();
    const user = await auth.create();
    await auth.api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Admins', members: [{ value: user.id }] },
      headers: bearer(TOKEN),
    });
    expect(auth.projections.at(-1)).toMatchObject({
      isNewUser: false,
      profile: { ...ADA_PROFILE, scimUserId: user.id },
    });
  });

  it('reports isNewUser false when a re-created SCIM User relinks its Better Auth user', async () => {
    const auth = await createRecordingAuth();
    const first = await auth.create();
    const [link] = await rows<{ user_id: string }>('scim_user');
    await auth.api.deleteSCIMUser({ params: { userId: first.id }, headers: bearer(TOKEN) });
    await auth.create({ externalId: 'ada-external' });
    expect(link).toBeDefined();
    expect(auth.identities.at(-1)).toMatchObject({ userId: link?.user_id, isNewUser: false });
  });
});

describe('afterCommit in hook contexts', () => {
  it('runs after the batch commits, from reconcile hooks and resolveUser', async () => {
    const seen: string[] = [];
    const auth = await createRecordingAuth({
      identity: {
        resolveUser: (_input, { afterCommit }) => {
          afterCommit(async () => {
            const stored = await rows('scim_user');
            seen.push(`resolve:${stored.length}`);
          });
          return { action: 'create' };
        },
      },
      projection: {
        reconcileUser: (state, { afterCommit }) => {
          afterCommit(async () => {
            const stored = await rows('scim_user');
            seen.push(`project:${state.profile?.email}:${stored.length}`);
          });
        },
      },
    });
    await auth.create();
    expect(seen).toEqual(['resolve:1', 'project:ada.lovelace@example.com:1']);
  });

  it('never runs when the batch rolls back', async () => {
    const seen: string[] = [];
    const auth = await createRecordingAuth({
      projection: {
        reconcileUser: (_state, { database, afterCommit }) => {
          afterCommit(() => void seen.push('ran'));
          return [database.prepare('INSERT INTO missing_table (id) VALUES (1)')];
        },
      },
    });
    await expect(auth.create()).rejects.toThrow(/no such table/);
    expect(await rows('scim_user')).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('logs a failing callback, runs the rest, and answers normally', async () => {
    const seen: string[] = [];
    const auth = await createRecordingAuth({
      projection: {
        reconcileUser: (_state, { afterCommit }) => {
          afterCommit(() => {
            throw new Error('cache unavailable');
          });
          afterCommit(() => void seen.push('second'));
        },
      },
    });
    const user = await auth.create();
    expect(user.id).toBeTruthy();
    expect(seen).toEqual(['second']);
    expect(auth.logged).toContain('SCIM after-commit callback failed');
    expect(await testDatabase().prepare('SELECT COUNT(*) AS n FROM scim_user').first()).toEqual({ n: 1 });
  });
});
