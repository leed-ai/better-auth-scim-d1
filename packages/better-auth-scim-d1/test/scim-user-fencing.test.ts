// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-user-fencing.test.ts and scim-provisioning-domain.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import {
  authorization,
  createAuthOnSameDatabase,
  createIdentityFixture,
  expectSCIMError,
  PATCH_SCHEMA,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headers = authorization('connection-a-token');
const retire = async () =>
  await testDatabase()
    .prepare("UPDATE scim_connection SET status = 'complete' WHERE id = 'workforce-a'")
    .run();

const connection = (provisioningDomainId: string) => ({
  id: 'workforce',
  provisioningDomainId,
  credentials: [{ type: 'bearer', id: 'test-scim-token', token: 'test-scim-token' }] as const,
});

describe('SCIM User connection fencing', () => {
  it('rejects a no-op PATCH once the connection has retired', async () => {
    const { api } = await createIdentityFixture();
    const user = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers,
    });
    await retire();
    const body = await expectSCIMError(
      api.patchSCIMUser({
        params: { userId: user.id },
        body: { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: true }] },
        headers,
      }),
      401,
    );
    expect(body['detail']).toBe('SCIM connection is decommissioned');
  });

  it('rolls a write back when the connection retires before its batch commits', async () => {
    let retireDuringRequest = false;
    const { api } = await createIdentityFixture({
      identity: {
        async reconcileUser() {
          if (!retireDuringRequest) return;
          retireDuringRequest = false;
          await retire();
        },
      },
    });
    const user = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers,
    });
    retireDuringRequest = true;
    await expectSCIMError(
      api.patchSCIMUser({
        params: { userId: user.id },
        body: {
          schemas: [PATCH_SCHEMA],
          Operations: [{ op: 'replace', path: 'displayName', value: 'Too late' }],
        },
        headers,
      }),
      401,
    );
    expect((await persisted.scimUsers())[0]?.displayName).not.toBe('Too late');
    expect(await persisted.guards()).toEqual([]);
  });
});

describe('SCIM provisioning domain immutability', () => {
  it('rejects configuration drift instead of moving persisted resources', async () => {
    const original = await createTestAuth({ connections: [connection('workspace-original')] });
    const tokenHeaders = authorization('test-scim-token');
    const user = await original.api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers: tokenHeaders,
    });
    const drifted = createAuthOnSameDatabase({ connections: [connection('workspace-drifted')] });
    await expect(
      drifted.api.getSCIMUser({ params: { userId: user.id }, headers: tokenHeaders }),
    ).rejects.toMatchObject({
      statusCode: 409,
    });
    expect((await persisted.scimUsers())[0]?.provisioningDomainId).toBe('workspace-original');
  });

  it('rejects domain drift after provisioning a User before creating another', async () => {
    const original = await createTestAuth({ connections: [connection('workspace-original')] });
    const tokenHeaders = authorization('test-scim-token');
    await original.api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers: tokenHeaders,
    });
    const drifted = createAuthOnSameDatabase({ connections: [connection('workspace-drifted')] });
    await expect(
      drifted.api.createSCIMUser({
        body: { schemas: [USER_SCHEMA], userName: 'grace@example.com' },
        headers: tokenHeaders,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(await persisted.scimConnections()).toEqual([
      expect.objectContaining({ id: 'workforce', provisioningDomainId: 'workspace-original' }),
    ]);
    expect(await persisted.scimUsers()).toHaveLength(1);
    expect(await persisted.users()).toHaveLength(1);
  });
});
