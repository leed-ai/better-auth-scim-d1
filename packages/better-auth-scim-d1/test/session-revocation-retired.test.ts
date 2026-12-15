// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMConnectionOptions } from '../src/configuration.ts';
import type { SCIMIdentityState, SCIMProjectedUserState } from '../src/hook-types.ts';
import {
  authorization,
  CONNECTION_A,
  createIdentityFixture,
  seedSession,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

/** A second connection provisioning the same domain as connection A. */
const SAME_DOMAIN_B = {
  id: 'workforce-a-second',
  provisioningDomainId: 'workforce-a',
  credentials: [{ type: 'bearer', id: 'second-token', token: 'second-token' }],
} as const satisfies SCIMConnectionOptions;

/** A user provisioned only by connection A, which is then decommissioned; connection B has another user. */
async function createRetiredUser() {
  const identities: SCIMIdentityState[] = [];
  const projections: SCIMProjectedUserState[] = [];
  const instance = await createIdentityFixture({
    connections: [CONNECTION_A, SAME_DOMAIN_B],
    identity: {
      reconcileUser(state) {
        identities.push(state);
      },
    },
    projection: {
      reconcileUser(state) {
        projections.push(state);
      },
    },
  });
  const { api } = instance;
  await api.createSCIMUser({
    body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
    headers: authorization('connection-a-token'),
  });
  await api.createSCIMUser({
    body: { schemas: [USER_SCHEMA], userName: 'grace@example.com' },
    headers: authorization('second-token'),
  });
  const userId =
    (await persisted.scimUsers()).find((user) => user.userName === 'ada@example.com')?.userId ?? '';
  await seedSession(userId, 'before-retirement');
  await api.decommissionSCIMConnection({ body: { connectionId: CONNECTION_A.id } });
  expect(identities.filter((state) => state.userId === userId).at(-1)?.deactivated).toBe(true);
  expect((await persisted.sessions()).map((session) => session['id'])).toEqual([]);
  await seedSession(userId, 'after-retirement');
  const ofUser = <State extends { userId: string }>(states: State[], from: number) =>
    states.slice(from).filter((state) => state.userId === userId);
  return { ...instance, userId, identities, projections, ofUser };
}

describe('session revocation after a connection was retired', () => {
  it('does not report a replayed projection as a deactivation', async () => {
    const { api, projections, ofUser } = await createRetiredUser();
    const seen = projections.length;
    await api.reconcileSCIMProjection({ body: { provisioningDomainId: 'workforce-a' } });
    expect(ofUser(projections, seen)).toEqual([
      expect.objectContaining({ active: false, deactivated: false }),
    ]);
    expect((await persisted.sessions()).map((session) => session['id'])).toEqual(['after-retirement']);
  });

  it('keeps the session when another connection of the domain is decommissioned', async () => {
    const { api, identities, projections, ofUser } = await createRetiredUser();
    const seenIdentities = identities.length;
    const seenProjections = projections.length;
    await api.decommissionSCIMConnection({ body: { connectionId: SAME_DOMAIN_B.id } });
    expect(ofUser(identities, seenIdentities)).toEqual([expect.objectContaining({ deactivated: false })]);
    expect(ofUser(projections, seenProjections)).toEqual([expect.objectContaining({ deactivated: false })]);
    expect((await persisted.sessions()).map((session) => session['id'])).toEqual(['after-retirement']);
  });
});
