// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { TestSCIMOptions } from './support/auth.ts';
import { rows } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import {
  createGroupFixture,
  GROUP_CONNECTION_ID,
  grantTotals,
  seedProvisionedIdentities,
} from './support/group-fixture.ts';
import { persisted } from './support/persisted.ts';

const DOMAIN = GROUP_CONNECTION_ID;

interface PendingRow {
  provisioning_domain_id: string;
  user_id: string;
  lease_id: string | null;
  lease_expires_at: string | null;
}

const pending = async () => await rows<PendingRow>('scim_projection_pending');

/** A Group fixture whose projection maps every Group to `member`, logging what Better Auth logs. */
async function createFixture(scim: Omit<TestSCIMOptions, 'connections'> = {}) {
  const reconciled: string[] = [];
  const logged: string[] = [];
  const fixture = await createGroupFixture(
    {
      projection: {
        roles: { map: () => ['member'], exists: () => true },
        reconcileUser: (state) => void reconciled.push(state.userId),
      },
      ...scim,
    },
    { logger: { level: 'error', log: (_level, message) => void logged.push(message) } },
  );
  return { ...fixture, reconciled, logged };
}

describe('projection past maxInlineProjectionUsers', () => {
  it('commits the first page with the change and the rest as pending work in the same batch', async () => {
    const scheduled: { provisioningDomainId: string; groups: number }[] = [];
    const fixture = await createFixture({
      scheduleProjection: async (input) => {
        scheduled.push({ ...input, groups: (await persisted.scimGroups()).length });
      },
    });
    const members = await seedProvisionedIdentities(120, 'paged');
    await fixture.createGroup('Everyone', members);
    expect(fixture.reconciled).toHaveLength(50);
    expect(await grantTotals('member')).toEqual({ users: 50, grants: 50 });
    expect((await pending()).map((row) => row.user_id)).toEqual(
      members.slice(50).map((id) => id.replace('scim-user', 'user')),
    );
    // Called once, after the batch committed (the Group is already readable).
    expect(scheduled).toEqual([{ provisioningDomainId: DOMAIN, groups: 1 }]);

    expect(
      await fixture.api.processPendingSCIMProjection({ body: { provisioningDomainId: DOMAIN } }),
    ).toEqual({ provisioningDomainId: DOMAIN, processedUsers: 50, hasMore: true });
    expect(await fixture.processPendingProjection()).toEqual([20]);
    expect(await grantTotals('member')).toEqual({ users: 120, grants: 120 });
    expect(new Set(fixture.reconciled).size).toBe(120);
    expect(await pending()).toEqual([]);
    expect(await persisted.guards()).toEqual([]);
  });

  it('honors a smaller maxInlineProjectionUsers for the inline page and every pending page', async () => {
    const fixture = await createFixture({
      maxInlineProjectionUsers: 10,
      scheduleProjection: () => undefined,
    });
    await fixture.createGroup('Everyone', await seedProvisionedIdentities(35, 'small'));
    expect(fixture.reconciled).toHaveLength(10);
    expect(await fixture.processPendingProjection()).toEqual([10, 10, 5]);
  });

  it('answers the identity provider and keeps the work when scheduleProjection fails', async () => {
    const fixture = await createFixture({
      scheduleProjection: () => {
        throw new Error('queue unavailable');
      },
    });
    const group = await fixture.createGroup('Everyone', await seedProvisionedIdentities(60, 'failing'));
    expect(group.id).toBeTruthy();
    expect(await pending()).toHaveLength(10);
    expect(fixture.logged).toContain('SCIM after-commit callback failed');
  });

  it('processes one page on each later SCIM request when nothing schedules the work', async () => {
    const fixture = await createFixture();
    const group = await fixture.createGroup('Everyone', await seedProvisionedIdentities(120, 'drained'));
    expect(await pending()).toHaveLength(70);
    const read = async () =>
      await fixture.api.getSCIMGroup({ params: { groupId: group.id }, headers: fixture.headers });
    await read();
    expect(await pending()).toHaveLength(20);
    await read();
    expect(await pending()).toEqual([]);
    expect(await grantTotals('member')).toEqual({ users: 120, grants: 120 });
  });

  it('leaves later requests alone when the application schedules the work', async () => {
    const fixture = await createFixture({ scheduleProjection: () => undefined });
    const group = await fixture.createGroup('Everyone', await seedProvisionedIdentities(60, 'scheduled'));
    await fixture.api.getSCIMGroup({ params: { groupId: group.id }, headers: fixture.headers });
    expect(await pending()).toHaveLength(10);
  });

  it('writes no pending work when the inline page rolls back', async () => {
    const fixture = await createFixture({
      projection: {
        reconcileUser: () => {
          throw new Error('application refused');
        },
      },
    });
    await expect(
      fixture.createGroup('Everyone', await seedProvisionedIdentities(60, 'rolled-back')),
    ).rejects.toMatchObject({ statusCode: 500 });
    expect(await persisted.scimGroups()).toEqual([]);
    expect(await pending()).toEqual([]);
  });

  it('runs concurrent processors on disjoint pages and converges', async () => {
    const fixture = await createFixture({ scheduleProjection: () => undefined });
    await fixture.createGroup('Everyone', await seedProvisionedIdentities(150, 'concurrent'));
    const process = async () =>
      await fixture.api.processPendingSCIMProjection({ body: { provisioningDomainId: DOMAIN } });
    const results = await Promise.all([process(), process()]);
    expect(results.map((result) => result.processedUsers).toSorted((a, b) => a - b)).toEqual([50, 50]);
    await fixture.processPendingProjection();
    expect(await pending()).toEqual([]);
    expect(await grantTotals('member')).toEqual({ users: 150, grants: 150 });
    expect(await persisted.guards()).toEqual([]);
  });

  it('skips a page another caller holds until its lease expires', async () => {
    const fixture = await createFixture({ scheduleProjection: () => undefined });
    await fixture.createGroup('Everyone', await seedProvisionedIdentities(60, 'leased'));
    const future = new Date(Date.now() + 60_000).toISOString();
    await testDatabase()
      .prepare("UPDATE scim_projection_pending SET lease_id = 'other', lease_expires_at = ?")
      .bind(future)
      .run();
    const process = async () =>
      await fixture.api.processPendingSCIMProjection({ body: { provisioningDomainId: DOMAIN } });
    expect(await process()).toEqual({ provisioningDomainId: DOMAIN, processedUsers: 0, hasMore: true });
    await testDatabase()
      .prepare("UPDATE scim_projection_pending SET lease_expires_at = '2000-01-01T00:00:00.000Z'")
      .run();
    expect(await process()).toEqual({ provisioningDomainId: DOMAIN, processedUsers: 10, hasMore: false });
  });

  it('releases a page whose batch fails, so the next caller retries it', async () => {
    let failing = true;
    let pendingPage = false;
    const fixture = await createFixture({
      scheduleProjection: () => undefined,
      projection: {
        reconcileUser: () => {
          if (failing && pendingPage) throw new Error('application unavailable');
        },
      },
    });
    await fixture.createGroup('Everyone', await seedProvisionedIdentities(60, 'released'));
    pendingPage = true;
    await expect(
      fixture.api.processPendingSCIMProjection({ body: { provisioningDomainId: DOMAIN } }),
    ).rejects.toMatchObject({ statusCode: 500 });
    expect((await pending()).every((row) => row.lease_id === null)).toBe(true);
    failing = false;
    expect(await fixture.processPendingProjection()).toEqual([10]);
  });

  it('releases a pending user from a claim when a new change re-records it', async () => {
    const fixture = await createFixture({ scheduleProjection: () => undefined });
    const members = await seedProvisionedIdentities(60, 'repended');
    const group = await fixture.createGroup('Everyone', members);
    await testDatabase()
      .prepare(
        "UPDATE scim_projection_pending SET lease_id = 'stale', lease_expires_at = '2999-01-01T00:00:00.000Z'",
      )
      .run();
    await fixture.api.patchSCIMGroup({
      params: { groupId: group.id },
      body: {
        schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
        Operations: [{ op: 'replace', path: 'displayName', value: 'Everyone renamed' }],
      },
      headers: fixture.headers,
    });
    expect((await pending()).every((row) => row.lease_id === null)).toBe(true);
    expect(await pending()).toHaveLength(10);
  });

  it('rejects an invalid maxInlineProjectionUsers', async () => {
    for (const maxInlineProjectionUsers of [0, 1001, 2.5]) {
      await expect(createFixture({ maxInlineProjectionUsers })).rejects.toThrow(/maxInlineProjectionUsers/);
    }
  });
});
