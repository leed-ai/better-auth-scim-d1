// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-managed-connections.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { ALL_SCOPES, rows } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { createCreationRequestId, createManagedInstance, DAY, MANAGED_ENDPOINTS } from './support/managed.ts';

describe('SCIM managed connections', () => {
  it('creates, lists, and gets a tenant-scoped connection without storing its token', async () => {
    const instance = await createManagedInstance();
    const api: Record<string, unknown> = instance.api;
    const expiresAt = new Date(Date.now() + DAY);
    const raw = `  ${createCreationRequestId()}  `;
    const created = await instance.create({ creationRequestId: raw, expiresAt });
    const listed = await instance.api.listSCIMManagedConnections({
      body: { provisioningDomainId: 'organization-acme' },
    });
    const fetched = await instance.api.getSCIMManagedConnection({
      body: { connectionId: created.connection.connectionId, provisioningDomainId: 'organization-acme' },
    });
    const otherTenant = await instance.api.listSCIMManagedConnections({
      body: { provisioningDomainId: 'organization-other' },
    });
    const events = await instance.api.listSCIMManagedConnectionEvents({
      body: { connectionId: created.connection.connectionId, provisioningDomainId: 'organization-acme' },
    });
    const stored = await rows('scim_managed_credential');

    expect(created.connection.connectionId).toMatch(/^ba_scim_connection_[A-Za-z0-9_-]+$/);
    expect(created.connection.creationRequestId).toBe(raw.trim());
    expect(created.credential.credentialId).toMatch(/^ba_scim_credential_[A-Za-z0-9_-]+$/);
    expect(created.token).toMatch(new RegExp(`^${created.credential.credentialId}\\.[A-Za-z0-9_-]+$`));
    expect(created.credential).toMatchObject({
      status: 'active',
      scopes: ALL_SCOPES,
      expiresAt,
      createdBy: 'admin-acme',
    });
    expect(listed).toEqual({ connections: [created.connection] });
    expect(fetched.connection).toEqual(created.connection);
    expect(fetched.credentials).toEqual([created.credential]);
    expect(events.events.map((event) => event.type)).toEqual(['connection.created', 'credential.issued']);
    for (const event of events.events) expect(event).not.toHaveProperty('creationRequestId');
    expect(otherTenant).toEqual({ connections: [] });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: created.credential.credentialId,
      hash_version: 'v1',
      status: 'active',
    });
    expect(JSON.stringify(stored[0])).not.toContain(created.token.split('.').at(-1));
    for (const name of MANAGED_ENDPOINTS) {
      const endpoint = api[name];
      expect(endpoint).toBeTypeOf('function');
      expect(
        endpoint && typeof endpoint === 'function' && 'path' in endpoint ? endpoint.path : undefined,
      ).toBeFalsy();
    }
  });

  it('lists more than 100 connections of a provisioning domain', async () => {
    const instance = await createManagedInstance();
    for (let index = 0; index < 101; index += 1) await instance.create();
    const listed = await instance.api.listSCIMManagedConnections({
      body: { provisioningDomainId: 'organization-acme' },
    });
    expect(listed.connections).toHaveLength(101);
  });

  it('paginates managed connection events by sequence', async () => {
    const instance = await createManagedInstance();
    const created = await instance.create();
    const connectionId = created.connection.connectionId;
    const database = testDatabase();
    await database.batch(
      Array.from({ length: 100 }, (_, index) =>
        database
          .prepare(
            "INSERT INTO scim_managed_connection_event (connection_id, sequence, type, actor_id, credential_id, created_at) VALUES (?, ?, 'credential.rotated', 'admin-acme', ?, ?)",
          )
          .bind(
            connectionId,
            index + 3,
            created.credential.credentialId,
            new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
          ),
      ),
    );
    const page = async (body: Record<string, unknown>) =>
      await instance.api.listSCIMManagedConnectionEvents({
        body: { connectionId, provisioningDomainId: 'organization-acme', ...body },
      });
    const first = await page({});
    expect(first).toMatchObject({ limit: 100, offset: 0, total: 102 });
    expect(first.events.map((event) => event.sequence)).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 3),
    );
    expect((await page({ offset: 100 })).events.map((event) => event.sequence)).toEqual([1, 2]);
    expect((await page({ limit: 10, sortDirection: 'desc' })).events.map((event) => event.sequence)).toEqual([
      102, 101, 100, 99, 98, 97, 96, 95, 94, 93,
    ]);
    expect((await page({ limit: 10, sortDirection: 'asc' })).events.map((event) => event.sequence)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect((await page({ offset: 980 })).events).toEqual([]);
  });

  it('requires a bounded creation request ID and atomically rejects duplicate creation', async () => {
    const instance = await createManagedInstance();
    for (const creationRequestId of ['too-short', '😎'.repeat(8), 'x'.repeat(256), '                ']) {
      await expect(instance.create({ creationRequestId })).rejects.toMatchObject({ statusCode: 400 });
    }
    const results = await Promise.allSettled([
      instance.create({ creationRequestId: 'managed-duplicate-request' }),
      instance.create({ creationRequestId: 'managed-duplicate-request' }),
    ]);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      reason: { statusCode: 409, body: { code: 'SCIM_MANAGED_CREATION_REQUEST_ID_CONFLICT' } },
    });
    expect(await rows('scim_managed_connection')).toHaveLength(1);
    expect(await rows('scim_managed_credential')).toHaveLength(1);
    expect(await rows('scim_managed_connection_event')).toHaveLength(2);
    expect(await rows('scim_request_guard')).toHaveLength(0);
  });
});
