// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-projection.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMIdentityState } from '../src/hook-types.ts';
import { createTestAuth, scimHeaders } from './support/auth.ts';
import { seedBetterAuthUser, seedSession } from './support/identity.ts';
import { testDatabase } from './support/database.ts';
import { persisted } from './support/persisted.ts';
import {
  bearer,
  bindingRow,
  connection,
  DOMAIN,
  GROUP_SCHEMA,
  recordProjections,
  seedBinding,
  seedSCIMUserStatement,
  seedUserStatements,
  USER_SCHEMA,
} from './support/projection.ts';

const CONNECTION_A = connection('workforce-a', 'token-a');
const CONNECTION_B = connection('workforce-b', 'token-b');

async function roles(): Promise<string[]> {
  return (await persisted.scimGrants())
    .map((grant) => String(grant['role']))
    .toSorted((a, b) => a.localeCompare(b));
}

describe('SCIM connection decommissioning and projection', () => {
  it('decommissions one connection without resurrecting its grants', async () => {
    const projections = recordProjections();
    const identities: SCIMIdentityState[] = [];
    const { api, request } = await createTestAuth({
      connections: [CONNECTION_A, CONNECTION_B],
      identity: {
        resolveUser: () => ({ action: 'link', userId: 'shared-user', profile: 'preserve' }),
        reconcileUser: (state) => void identities.push(state),
      },
      projection: {
        roles: { map: ({ source }) => (source.externalId ? [source.externalId] : []), exists: () => true },
        reconcileUser: projections.reconcileUser,
      },
    });
    await seedBetterAuthUser({ id: 'shared-user', email: 'shared@example.com', name: 'Shared User' });
    const create = async (userName: string, token: string) =>
      await api.createSCIMUser({ body: { schemas: [USER_SCHEMA], userName }, headers: bearer(token) });
    const userA = await create('source-a@example.com', 'token-a');
    const userB = await create('source-b@example.com', 'token-b');
    for (const [user, role, token] of [
      [userA, 'role-a', 'token-a'],
      [userB, 'role-b', 'token-b'],
    ] as const) {
      await api.createSCIMGroup({
        body: { schemas: [GROUP_SCHEMA], externalId: role, displayName: role, members: [{ value: user.id }] },
        headers: bearer(token),
      });
    }
    expect(await roles()).toEqual(['role-a', 'role-b']);

    const result = await api.decommissionSCIMConnection({ body: { connectionId: 'workforce-a' } });
    const expected = {
      connectionId: 'workforce-a',
      provisioningDomainId: DOMAIN,
      status: 'complete',
      decommissionedAt: expect.any(Date),
      completedAt: expect.any(Date),
      retryAfter: null,
      reconciledUsers: 1,
      batches: 1,
    };
    expect(result).toEqual(expected);
    expect(await roles()).toEqual(['role-b']);
    const sourceB = { id: userB.id, connectionId: 'workforce-b', provisioningDomainId: DOMAIN, active: true };
    expect(projections.states.at(-1)).toMatchObject({
      provisioningDomainId: DOMAIN,
      userId: 'shared-user',
      active: true,
      sources: [sourceB],
      grants: [{ role: 'role-b' }],
    });
    expect(identities.at(-1)).toMatchObject({ userId: 'shared-user', active: true, sources: [sourceB] });
    expect((await persisted.scimUsers()).map((user) => user.id).toSorted()).toEqual(
      [userA.id, userB.id].toSorted(),
    );

    const rejected = await request('/scim/v2/Users', { headers: scimHeaders('token-a') });
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');

    const firstDecommissionedAt = (await bindingRow('workforce-a'))?.['decommissioned_at'];
    expect(await api.decommissionSCIMConnection({ body: { connectionId: 'workforce-a' } })).toEqual(result);
    expect((await bindingRow('workforce-a'))?.['decommissioned_at']).toBe(firstDecommissionedAt);
    expect(await roles()).toEqual(['role-b']);
  });

  it('rolls back an authenticated mutation fenced after decommissioning', async () => {
    const resolutionStarted = Promise.withResolvers<void>();
    const resolutionReleased = Promise.withResolvers<void>();
    const { api } = await createTestAuth({
      connections: [connection('workforce', 'test-scim-token')],
      identity: {
        async resolveUser() {
          resolutionStarted.resolve();
          await resolutionReleased.promise;
          return { action: 'create' };
        },
      },
    });
    const create = api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'in-flight@example.com' },
      headers: bearer('test-scim-token'),
    });
    const outcome = create.catch((error: unknown) => error);
    await resolutionStarted.promise;
    // The connection has not written yet, so retiring it names its provisioning domain.
    const decommissioned = await api.decommissionSCIMConnection({
      body: { connectionId: 'workforce', provisioningDomainId: DOMAIN },
    });
    resolutionReleased.resolve();

    expect(await outcome).toMatchObject({ message: 'SCIM connection is decommissioned' });
    expect(decommissioned.status).toBe('complete');
    expect(await persisted.users()).toEqual([]);
    expect(await persisted.scimSubjects()).toEqual([]);
    expect(await persisted.scimUsers()).toEqual([]);
    expect(await persisted.guards()).toEqual([]);
  });

  it('fails closed on a non-active binding without retirement metadata', async () => {
    const projections = recordProjections();
    const { api, request } = await createTestAuth({
      connections: [CONNECTION_A, CONNECTION_B],
      projection: { reconcileUser: projections.reconcileUser },
    });
    await seedBinding('workforce-a', {
      status: 'complete',
      revision: 3,
      decommission_reconciled_user_count: 1,
      decommission_batch_count: 1,
    });
    await testDatabase().batch([
      ...seedUserStatements('user'),
      seedSCIMUserStatement('scim-user-a', 'workforce-a', 'user'),
      seedSCIMUserStatement('scim-user-b', 'workforce-b', 'user'),
    ]);

    await api.reconcileSCIMProjection({ body: { provisioningDomainId: DOMAIN } });
    const rejected = await request('/scim/v2/Users', { headers: scimHeaders('token-a') });

    expect(projections.states.at(-1)?.sources).toEqual([
      { id: 'scim-user-b', connectionId: 'workforce-b', provisioningDomainId: DOMAIN, active: true },
    ]);
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');
  });

  it('decommissions lifecycle state without requiring an access projection', async () => {
    const identities: SCIMIdentityState[] = [];
    const { api } = await createTestAuth({
      connections: [connection('workforce', 'test-scim-token')],
      identity: { reconcileUser: (state) => void identities.push(state) },
    });
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'managed@example.com' },
      headers: bearer('test-scim-token'),
    });
    const [linked] = await persisted.scimUsers();
    if (!linked) throw new Error('Expected linked SCIM User');
    const now = new Date().toISOString();
    await testDatabase()
      .prepare(
        "INSERT INTO scim_projection_grant (scim_user_id, source_kind, source_id, role, connection_id, provisioning_domain_id, user_id, source_value, created_at, updated_at) VALUES (?, 'group', 'retired-group', 'retired-role', 'workforce', ?, ?, NULL, ?, ?)",
      )
      .bind(created.id, DOMAIN, linked.userId, now, now)
      .run();
    await seedSession(linked.userId, 'session');

    expect(await api.decommissionSCIMConnection({ body: { connectionId: 'workforce' } })).toEqual({
      connectionId: 'workforce',
      provisioningDomainId: DOMAIN,
      status: 'complete',
      decommissionedAt: expect.any(Date),
      completedAt: expect.any(Date),
      retryAfter: null,
      reconciledUsers: 1,
      batches: 1,
    });
    expect(identities.at(-1)).toEqual({
      userId: linked.userId,
      active: false,
      deactivated: true,
      isNewUser: false,
      sources: [],
    });
    expect(await persisted.sessions()).toEqual([]);
    expect(await persisted.scimGrants()).toEqual([]);
    expect((await persisted.scimSubjects())[0]?.['profileSourceId']).toBeNull();
    expect(await persisted.scimUsers()).toHaveLength(1);
  });
});
