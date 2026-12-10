// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-identity-resolution.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SecondaryStorage } from 'better-auth';
import { describe, expect, it } from 'vite-plus/test';

import {
  authorization,
  CONNECTION_A,
  CONNECTION_B,
  createIdentityFixture,
  expectSCIMError,
  PATCH_SCHEMA,
  preserveExistingUser,
  seedBetterAuthUser,
  seedSession,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headersA = authorization('connection-a-token');
const headersB = authorization('connection-b-token');
const deactivate = { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: false }] };

describe('SCIM identity lifecycle', () => {
  it('reprovisions an inactive SCIM User when POST reuses its externalId', async () => {
    let resolveUserCalls = 0;
    const { api } = await createIdentityFixture({
      identity: {
        resolveUser() {
          resolveUserCalls += 1;
          return { action: 'create' };
        },
      },
    });
    const first = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'inactive-restore@example.com',
        externalId: 'okta-soft-deactivated-subject',
        name: { givenName: 'Before', familyName: 'Restore' },
        displayName: 'Before Restore',
      },
      headers: headersA,
    });
    const original = (await persisted.scimUsers())[0];
    await api.patchSCIMUser({ params: { userId: first.id }, body: deactivate, headers: headersA });
    expect((await persisted.scimUsers())[0]?.active).toBe(false);

    const reprovisioned = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'inactive-restored@example.com',
        externalId: 'okta-soft-deactivated-subject',
        name: { givenName: 'After', familyName: 'Restore' },
        displayName: 'After Restore',
      },
      headers: headersA,
    });
    expect(reprovisioned).toMatchObject({
      id: first.id,
      active: true,
      userName: 'inactive-restored@example.com',
      displayName: 'After Restore',
    });
    expect(resolveUserCalls).toBe(1);
    expect(await persisted.scimUsers()).toHaveLength(1);
    expect((await persisted.scimUsers())[0]?.userId).toBe(original?.userId);
    expect(await persisted.users()).toEqual([
      expect.objectContaining({ email: 'inactive-restored@example.com', name: 'After Restore' }),
    ]);
    expect(await persisted.scimTombstones()).toEqual([]);
  });

  it('still rejects POST when the matching externalId belongs to an active SCIM User', async () => {
    const { api } = await createIdentityFixture();
    await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'active-collision@example.com',
        externalId: 'active-external-id',
      },
      headers: headersA,
    });
    const body = await expectSCIMError(
      api.createSCIMUser({
        body: {
          schemas: [USER_SCHEMA],
          userName: 'active-collision-other@example.com',
          externalId: 'active-external-id',
        },
        headers: headersA,
      }),
      409,
      'uniqueness',
    );
    expect(body['detail']).toBe('SCIM User externalId already exists');
  });

  it('still rejects inactive User reprovisioning when userName belongs to another user', async () => {
    const { api } = await createIdentityFixture();
    const inactive = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'username-collision-first@example.com',
        externalId: 'username-collision-subject',
      },
      headers: headersA,
    });
    await api.patchSCIMUser({ params: { userId: inactive.id }, body: deactivate, headers: headersA });
    await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'username-collision-second@example.com' },
      headers: headersA,
    });
    const body = await expectSCIMError(
      api.createSCIMUser({
        body: {
          schemas: [USER_SCHEMA],
          userName: 'username-collision-second@example.com',
          externalId: 'username-collision-subject',
        },
        headers: headersA,
      }),
      409,
      'uniqueness',
    );
    expect(body['detail']).toBe('SCIM User userName already exists');
    expect((await persisted.scimUsers()).find((source) => source.id === inactive.id)?.active).toBe(false);
  });

  it('revokes sessions only when the final linked source becomes inactive', async () => {
    const { api } = await createIdentityFixture({
      connections: [CONNECTION_A, CONNECTION_B],
      identity: preserveExistingUser('existing-user'),
    });
    const target = await seedBetterAuthUser();
    await seedSession(target.id);
    const sourceA = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'source-a@example.com' },
      headers: headersA,
    });
    const sourceB = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'source-b@example.com' },
      headers: headersB,
    });
    await api.patchSCIMUser({ params: { userId: sourceA.id }, body: deactivate, headers: headersA });
    expect(await persisted.sessions()).toEqual([expect.objectContaining({ id: 'existing-session' })]);
    await api.patchSCIMUser({ params: { userId: sourceB.id }, body: deactivate, headers: headersB });
    expect(await persisted.sessions()).toEqual([]);
  });

  it('does not let application callback mutation redirect session revocation', async () => {
    const { api } = await createIdentityFixture({
      identity: {
        ...preserveExistingUser('existing-user'),
        reconcileUser(state) {
          if (state.active) return;
          Object.assign(state, { active: true, userId: 'different-user' });
        },
      },
    });
    const target = await seedBetterAuthUser();
    await seedSession(target.id);
    const source = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'mutation-attempt@example.com' },
      headers: headersA,
    });
    await api.patchSCIMUser({ params: { userId: source.id }, body: deactivate, headers: headersA });
    expect(await persisted.sessions()).toEqual([]);
  });

  it('rejects a second source for the same User in one connection', async () => {
    const { api } = await createIdentityFixture({ identity: preserveExistingUser('existing-user') });
    await seedBetterAuthUser();
    await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'first-source@example.com' },
      headers: headersA,
    });
    await expectSCIMError(
      api.createSCIMUser({
        body: { schemas: [USER_SCHEMA], userName: 'second-source@example.com' },
        headers: headersA,
      }),
      409,
      'uniqueness',
    );
    expect(await persisted.users()).toHaveLength(1);
    expect(await persisted.scimUsers()).toHaveLength(1);
  });

  it('rejects a missing link target without persisting partial identity state', async () => {
    const { request } = await createIdentityFixture({ identity: preserveExistingUser('missing-user') });
    const response = await request('/scim/v2/Users', {
      method: 'POST',
      headers: { ...headersA, 'content-type': 'application/scim+json' },
      body: JSON.stringify({ schemas: [USER_SCHEMA], userName: 'missing-target@example.com' }),
    });
    expect(response.ok).toBe(false);
    expect({
      users: (await persisted.users()).length,
      subjects: (await persisted.scimSubjects()).length,
      sources: (await persisted.scimUsers()).length,
      connections: (await persisted.scimConnections()).length,
    }).toEqual({ users: 0, subjects: 0, sources: 0, connections: 0 });
  });

  it('rolls back profile, lifecycle, and session changes when reconciliation fails', async () => {
    let rejectReconciliation = false;
    const { api } = await createIdentityFixture({
      identity: {
        resolveUser: () => ({ action: 'link', userId: 'existing-user', profile: 'manage' }),
        reconcileUser: () => {
          if (rejectReconciliation) throw new Error('Application lifecycle reconciliation failed');
        },
      },
    });
    const target = await seedBetterAuthUser();
    await seedSession(target.id);
    const source = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'managed-source@example.com',
        displayName: 'Managed Before Failure',
      },
      headers: headersA,
    });
    const revisionBeforeFailure = (await persisted.scimSubjects())[0]?.['revision'];
    rejectReconciliation = true;
    await expect(
      api.patchSCIMUser({
        params: { userId: source.id },
        body: {
          schemas: [PATCH_SCHEMA],
          Operations: [{ op: 'replace', value: { active: false, displayName: 'Managed After Failure' } }],
        },
        headers: headersA,
      }),
    ).rejects.toThrow('SCIM identity reconciliation failed');
    expect((await persisted.scimUsers())[0]).toMatchObject({
      id: source.id,
      active: true,
      displayName: 'Managed Before Failure',
    });
    expect((await persisted.users())[0]).toMatchObject({ name: 'Managed Before Failure' });
    expect(await persisted.sessions()).toEqual([expect.objectContaining({ id: 'existing-session' })]);
    expect((await persisted.scimSubjects())[0]?.['revision']).toBe(revisionBeforeFailure);
    expect(await persisted.guards()).toEqual([]);
  });

  it('does not report a committed User as failed when the session cache is unavailable', async () => {
    const failing: SecondaryStorage = {
      get: () => null,
      getAndDelete: () => null,
      increment: () => {
        throw new Error('cache unavailable');
      },
      set: () => {
        throw new Error('cache unavailable');
      },
      delete: () => {
        throw new Error('cache unavailable');
      },
    };
    const { api } = await createIdentityFixture(
      { identity: { resolveUser: () => ({ action: 'link', userId: 'existing-user', profile: 'manage' }) } },
      { secondaryStorage: failing, session: { storeSessionInDatabase: true } },
    );
    await seedBetterAuthUser();
    const source = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'cache-failure-managed-user',
        displayName: 'Committed Despite Cache Failure',
        emails: [{ value: 'cache-failure@example.com', primary: true }],
      },
      headers: headersA,
    });
    expect(source.id).toBe((await persisted.scimUsers())[0]?.id);
    expect((await persisted.users())[0]).toMatchObject({
      name: 'Committed Despite Cache Failure',
      email: 'cache-failure@example.com',
    });
  });
});
