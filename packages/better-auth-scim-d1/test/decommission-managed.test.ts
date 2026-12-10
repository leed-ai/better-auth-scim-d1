// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-managed-connections.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { ALL_SCOPES } from './support/auth.ts';
import { createManagedDecommissionFixture } from './support/managed-decommission.ts';
import { persisted } from './support/persisted.ts';

describe('SCIM managed connection decommissioning', () => {
  it('decommissions managed credentials before canonical reconciliation and remains retry-safe', async () => {
    const instance = await createManagedDecommissionFixture();
    expect(await instance.createUser('decommission@example.com')).toMatchObject({ status: 201 });
    const first = await instance.decommission();
    const repeated = await instance.decommission();
    const rejected = await instance.listUsers();
    const events = await instance.api.listSCIMManagedConnectionEvents({ body: instance.connection });
    expect(first.connection.status).toBe('decommissioned');
    expect(first.credentials).toEqual([expect.objectContaining({ status: 'decommissioned' })]);
    expect(first.decommission.status).toBe('complete');
    expect(repeated.connection).toEqual(first.connection);
    expect(rejected.status).toBe(401);
    expect(events.events.map((event) => event.type)).toEqual([
      'connection.created',
      'credential.issued',
      'connection.decommissioning',
      'connection.decommissioned',
    ]);
    expect(await persisted.scimConnections()).toEqual([
      expect.objectContaining({
        id: instance.connection.connectionId,
        provisioningDomainId: 'organization-acme',
        status: 'complete',
      }),
    ]);
    await expect(
      instance.api.rotateSCIMManagedCredential({
        body: {
          ...instance.connection,
          actorId: 'admin-acme',
          scopes: ALL_SCOPES,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('keeps credentials disabled after a canonical decommission failure and completes on retry', async () => {
    let failDecommission = false;
    const instance = await createManagedDecommissionFixture({
      projection: {
        reconcileUser() {
          if (failDecommission) throw new Error('simulated projection interruption');
        },
      },
    });
    expect(await instance.createUser('retry@example.com')).toMatchObject({ status: 201 });
    failDecommission = true;
    await expect(instance.decommission()).rejects.toThrow('SCIM projection reconciliation failed');
    const interrupted = await instance.api.getSCIMManagedConnection({ body: instance.connection });
    const rejected = await instance.listUsers();
    failDecommission = false;
    const retried = await instance.decommission();
    expect(interrupted.connection.status).toBe('decommissioning');
    expect(interrupted.credentials).toEqual([expect.objectContaining({ status: 'decommissioned' })]);
    expect(rejected.status).toBe(401);
    expect(retried.connection.status).toBe('decommissioned');
    expect(retried.decommission.status).toBe('complete');
    expect(await persisted.guards()).toEqual([]);
  });
});
