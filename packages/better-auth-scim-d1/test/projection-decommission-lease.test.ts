// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-projection.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth, scimHeaders } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { bindingRow, connection, DOMAIN, seedBinding, seedProvisionedUsers } from './support/projection.ts';

const TOKEN = 'test-scim-token';

describe('SCIM decommission checkpoints and leases', () => {
  it('checkpoints failed decommissioning and resumes from the next user', async () => {
    const attempts = new Map<string, number>();
    let failLastUser = true;
    const { api, request } = await createTestAuth({
      connections: [connection('workforce', TOKEN)],
      projection: {
        reconcileUser: ({ userId }) => {
          attempts.set(userId, (attempts.get(userId) ?? 0) + 1);
          if (failLastUser && userId === 'user-050') throw new Error('Projection unavailable');
        },
      },
    });
    await seedBinding('workforce');
    await seedProvisionedUsers(51, 'workforce');

    await expect(api.decommissionSCIMConnection({ body: { connectionId: 'workforce' } })).rejects.toThrow(
      'SCIM projection reconciliation failed',
    );
    expect(await bindingRow('workforce')).toMatchObject({
      status: 'reconciling',
      decommission_cursor_user_id: 'user-049',
      decommission_reconciled_user_count: 50,
      decommission_batch_count: 1,
      decommission_completed_at: null,
      decommission_lease_id: null,
      decommission_lease_expires_at: null,
      decommissioned_at: expect.any(String),
    });
    expect((await request('/scim/v2/Users', { headers: scimHeaders(TOKEN) })).status).toBe(401);

    failLastUser = false;
    expect(await api.decommissionSCIMConnection({ body: { connectionId: 'workforce' } })).toEqual({
      connectionId: 'workforce',
      provisioningDomainId: DOMAIN,
      status: 'complete',
      decommissionedAt: expect.any(Date),
      completedAt: expect.any(Date),
      retryAfter: null,
      reconciledUsers: 51,
      batches: 2,
    });
    expect(attempts.get('user-000')).toBe(1);
    expect(attempts.get('user-049')).toBe(1);
    expect(attempts.get('user-050')).toBe(2);
    expect(await bindingRow('workforce')).toMatchObject({
      status: 'complete',
      decommission_cursor_user_id: 'user-050',
      decommission_reconciled_user_count: 51,
      decommission_batch_count: 2,
      decommission_completed_at: expect.any(String),
      decommission_lease_id: null,
      decommission_lease_expires_at: null,
    });
  });

  it('commits each page once when an expired lease is taken over during reconciliation', async () => {
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    let calls = 0;
    const { api } = await createTestAuth({
      connections: [connection('workforce', TOKEN)],
      projection: {
        async reconcileUser() {
          calls += 1;
          if (calls > 1) return;
          started.resolve();
          await released.promise;
        },
      },
    });
    await seedBinding('workforce');
    await seedProvisionedUsers(1, 'workforce');

    const first = api.decommissionSCIMConnection({ body: { connectionId: 'workforce' } });
    await started.promise;
    await testDatabase()
      .prepare('UPDATE scim_connection SET decommission_lease_expires_at = ? WHERE id = ?')
      .bind(new Date(Date.now() - 60_000).toISOString(), 'workforce')
      .run();
    const concurrent = await api.decommissionSCIMConnection({ body: { connectionId: 'workforce' } });
    released.resolve();
    const completed = await first;

    expect(concurrent).toMatchObject({ status: 'complete', reconciledUsers: 1, batches: 1 });
    expect(completed).toMatchObject({ status: 'complete', reconciledUsers: 1, batches: 1 });
    expect(calls).toBe(2);
    expect(await bindingRow('workforce')).toMatchObject({
      decommission_reconciled_user_count: 1,
      decommission_batch_count: 1,
    });
  });

  it('takes over an expired decommission worker lease', async () => {
    const decommissionedAt = '2026-01-02T00:00:00.000Z';
    const reconciledUsers: string[] = [];
    const { api } = await createTestAuth({
      connections: [connection('workforce', TOKEN)],
      projection: { reconcileUser: ({ userId }) => void reconciledUsers.push(userId) },
    });
    await seedBinding('workforce', {
      status: 'reconciling',
      revision: 3,
      decommission_cursor_user_id: 'user-049',
      decommission_reconciled_user_count: 50,
      decommission_batch_count: 1,
      decommissioned_at: decommissionedAt,
      decommission_lease_id: 'stopped-worker',
      decommission_lease_expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    await seedProvisionedUsers(1, 'workforce', 50);

    expect(await api.decommissionSCIMConnection({ body: { connectionId: 'workforce' } })).toEqual({
      connectionId: 'workforce',
      provisioningDomainId: DOMAIN,
      status: 'complete',
      decommissionedAt: new Date(decommissionedAt),
      completedAt: expect.any(Date),
      retryAfter: null,
      reconciledUsers: 51,
      batches: 2,
    });
    expect(reconciledUsers).toEqual(['user-050']);
    expect(await bindingRow('workforce')).toMatchObject({
      status: 'complete',
      decommission_reconciled_user_count: 51,
      decommission_batch_count: 2,
      decommission_lease_id: null,
      decommission_lease_expires_at: null,
    });
  });
});
