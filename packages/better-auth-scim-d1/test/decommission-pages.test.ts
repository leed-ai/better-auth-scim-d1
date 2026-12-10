// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMIdentityState } from '../src/hook-types.ts';
import { createManagedDecommissionFixture } from './support/managed-decommission.ts';
import { persisted } from './support/persisted.ts';

const USERS = 120;

async function provision(instance: Awaited<ReturnType<typeof createManagedDecommissionFixture>>) {
  for (let index = 0; index < USERS; index += 1) {
    const created = await instance.createUser(`user-${String(index).padStart(3, '0')}@example.com`);
    expect(created.status).toBe(201);
  }
}

describe('SCIM decommissioning in pages', () => {
  it('reconciles more than one page of users, one batch per page, ending every session', async () => {
    const states = new Map<string, SCIMIdentityState>();
    const instance = await createManagedDecommissionFixture({
      identity: { reconcileUser: (state) => void states.set(state.userId, state) },
    });
    await provision(instance);
    const [user] = await persisted.users();
    await instance.context.internalAdapter.createSession(String(user?.['id']));
    const result = await instance.decommission();
    expect(result.decommission).toMatchObject({ status: 'complete', reconciledUsers: USERS, batches: 3 });
    expect(states.size).toBe(USERS);
    expect([...states.values()].every((state) => !state.active && state.sources.length === 0)).toBe(true);
    expect(await persisted.sessions()).toEqual([]);
    expect(await persisted.scimConnections()).toEqual([
      expect.objectContaining({
        status: 'complete',
        decommissionReconciledUserCount: USERS,
        decommissionBatchCount: 3,
        decommissionLeaseId: null,
      }),
    ]);
    expect(await persisted.guards()).toEqual([]);
  });

  it('resumes from the last committed page after a hook fails mid-way', async () => {
    let calls = 0;
    let failOnCall: number | undefined;
    const reconciled: string[] = [];
    const instance = await createManagedDecommissionFixture({
      projection: {
        reconcileUser(state) {
          calls += 1;
          if (calls === failOnCall) throw new Error('simulated interruption on the second page');
          if (!state.active) reconciled.push(state.userId);
        },
      },
    });
    await provision(instance);
    failOnCall = calls + 51;
    await expect(instance.decommission()).rejects.toThrow('SCIM projection reconciliation failed');
    const [interrupted] = await persisted.scimConnections();
    expect(interrupted).toMatchObject({
      status: 'reconciling',
      decommissionReconciledUserCount: 50,
      decommissionBatchCount: 1,
      decommissionLeaseId: null,
    });
    const firstPage = new Set(reconciled);
    expect(firstPage.size).toBe(50);
    const result = await instance.decommission();
    expect(result.decommission).toMatchObject({ status: 'complete', reconciledUsers: USERS, batches: 3 });
    const resumed = reconciled.slice(50);
    expect(resumed).toHaveLength(USERS - 50);
    expect(resumed.some((userId) => firstPage.has(userId))).toBe(false);
    expect(await persisted.guards()).toEqual([]);
  });
});
