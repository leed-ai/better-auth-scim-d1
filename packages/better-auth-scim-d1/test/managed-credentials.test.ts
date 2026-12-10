// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-managed-connections.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { scimD1 } from '../src/scim-d1.ts';
import { ALL_SCOPES, HASH_SECRET, rows } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { createManagedInstance, credentialRow, DAY } from './support/managed.ts';

describe('SCIM managed credentials', () => {
  it('authenticates generated tokens, overlaps rotation, revokes immediately, and throttles last-used writes', async () => {
    const instance = await createManagedInstance({ lastUsedWriteIntervalSeconds: 3600 });
    const created = await instance.create();
    const body = { connectionId: created.connection.connectionId, provisioningDomainId: 'organization-acme' };
    const firstUse = await instance.probe(created.token, 'POST');
    const afterFirstUse = await credentialRow(created.credential.credentialId);
    const secondUse = await instance.probe(created.token);
    const afterSecondUse = await credentialRow(created.credential.credentialId);
    const rotated = await instance.api.rotateSCIMManagedCredential({
      body: { ...body, actorId: 'admin-acme', scopes: ALL_SCOPES, expiresAt: new Date(Date.now() + DAY) },
    });
    const oldDuringOverlap = await instance.probe(created.token);
    const newDuringOverlap = await instance.probe(rotated.token);
    const revoked = await instance.api.revokeSCIMManagedCredential({
      body: { ...body, credentialId: created.credential.credentialId, actorId: 'admin-acme' },
    });
    const oldAfterRevoke = await instance.probe(created.token);
    const newAfterRevoke = await instance.probe(rotated.token);
    const events = await instance.api.listSCIMManagedConnectionEvents({ body });

    expect(firstUse.status).toBe(200);
    expect(await firstUse.json()).toMatchObject({
      connection: { id: created.connection.connectionId, provisioningDomainId: 'organization-acme' },
      principal: { type: 'managed-bearer', credentialId: created.credential.credentialId },
    });
    expect(secondUse.status).toBe(200);
    expect(afterFirstUse?.['last_used_at']).toEqual(expect.any(String));
    expect(afterSecondUse?.['last_used_at']).toBe(afterFirstUse?.['last_used_at']);
    expect(rotated.token).not.toBe(created.token);
    expect(oldDuringOverlap.status).toBe(200);
    expect(newDuringOverlap.status).toBe(200);
    expect(revoked.credentials).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ credentialId: created.credential.credentialId, status: 'revoked' }),
        expect.objectContaining({ credentialId: rotated.credential.credentialId, status: 'active' }),
      ]),
    );
    expect(oldAfterRevoke.status).toBe(401);
    expect(newAfterRevoke.status).toBe(200);
    expect(events.events.map((event) => event.type)).toEqual([
      'connection.created',
      'credential.issued',
      'credential.rotated',
      'credential.revoked',
    ]);
    expect(events.events.map((event) => event.sequence)).toEqual([1, 2, 3, 4]);
  });

  it('uses tenant-qualified not-found behavior and atomically enforces active credential slots', async () => {
    const instance = await createManagedInstance({ maxActiveCredentials: 2 });
    const created = await instance.create();
    const rotateBody = {
      connectionId: created.connection.connectionId,
      provisioningDomainId: 'organization-acme',
      actorId: 'admin-acme',
      scopes: ALL_SCOPES,
      expiresAt: new Date(Date.now() + DAY),
    };
    const rotations = await Promise.allSettled([
      instance.api.rotateSCIMManagedCredential({ body: rotateBody }),
      instance.api.rotateSCIMManagedCredential({ body: rotateBody }),
    ]);
    const active = (
      await rows<{ status: string; active_slot_key: string }>('scim_managed_credential')
    ).filter(({ status }) => status === 'active');
    expect(rotations.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(rotations.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(active).toHaveLength(2);
    expect(new Set(active.map((row) => row.active_slot_key)).size).toBe(2);
    await expect(
      instance.api.getSCIMManagedConnection({
        body: { connectionId: created.connection.connectionId, provisioningDomainId: 'organization-other' },
      }),
    ).rejects.toMatchObject({ statusCode: 404, message: 'Managed SCIM connection not found' });
    await expect(
      instance.api.getSCIMManagedConnection({
        body: { connectionId: 'ba_scim_connection_missing', provisioningDomainId: 'organization-other' },
      }),
    ).rejects.toMatchObject({ statusCode: 404, message: 'Managed SCIM connection not found' });
  });

  it('keeps the managed bearer namespace catalog-only while preserving static-first dispatch', async () => {
    let verifierCalls = 0;
    const staticToken = 'ba_scim_credential_static-credential.static-secret';
    const instance = await createManagedInstance({
      connections: [
        {
          id: 'static-connection',
          credentials: [{ type: 'bearer', id: 'static-credential', token: staticToken }],
        },
      ],
      verifyBearerToken({ token }) {
        verifierCalls += 1;
        if (token !== 'application-token') return null;
        return {
          connection: {
            id: 'ba_scim_connection_application-collision',
            provisioningDomainId: 'organization-acme',
          },
          credentialId: 'application-credential',
          scopes: ALL_SCOPES,
        };
      },
    });
    expect((await instance.probe(staticToken)).status).toBe(200);
    expect((await instance.probe('ba_scim_credential_unknown.unknown-secret')).status).toBe(401);
    expect((await instance.probe('application-token')).status).toBe(401);
    expect(verifierCalls).toBe(1);
    expect(() =>
      scimD1({
        database: testDatabase(),
        connections: [
          {
            id: 'ba_scim_connection_static-collision',
            credentials: [{ type: 'bearer', id: 'credential', token: 'ordinary-static-token' }],
          },
        ],
        managedConnections: { credentialHashSecret: HASH_SECRET },
      }),
    ).toThrow('cannot use the reserved');
  });

  it('enforces explicit future expiry and exact scopes at issuance and request time', async () => {
    const instance = await createManagedInstance();
    await expect(instance.create({ expiresAt: new Date(Date.now() - 1) })).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(instance.create({ scopes: ['scim.users.read', 'scim.users.read'] })).rejects.toMatchObject({
      statusCode: 400,
    });
    const created = await instance.create({ scopes: ['scim.users.read'] });
    expect((await instance.probe(created.token)).status).toBe(200);
    expect((await instance.probe(created.token, 'POST')).status).toBe(403);
    await testDatabase()
      .prepare('UPDATE scim_managed_credential SET expires_at = ? WHERE id = ?')
      .bind(new Date(Date.now() - 1).toISOString(), created.credential.credentialId)
      .run();
    expect((await instance.probe(created.token)).status).toBe(401);
  });

  it('reclaims expired slots and never exceeds the cap during rotate-revoke races', async () => {
    const instance = await createManagedInstance({ maxActiveCredentials: 2 });
    const created = await instance.create();
    const body = {
      connectionId: created.connection.connectionId,
      provisioningDomainId: 'organization-acme',
      actorId: 'admin-acme',
    };
    const rotate = async () =>
      await instance.api.rotateSCIMManagedCredential({
        body: { ...body, scopes: ALL_SCOPES, expiresAt: new Date(Date.now() + DAY) },
      });
    const second = await rotate();
    await testDatabase()
      .prepare('UPDATE scim_managed_credential SET expires_at = ? WHERE id = ?')
      .bind(new Date(Date.now() - 1).toISOString(), created.credential.credentialId)
      .run();
    const replacement = await rotate();
    await Promise.allSettled([
      instance.api.revokeSCIMManagedCredential({
        body: { ...body, credentialId: second.credential.credentialId },
      }),
      rotate(),
    ]);
    const credentials = await rows<{
      id: string;
      status: string;
      expires_at: string;
      active_slot_key: string;
    }>('scim_managed_credential');
    const live = credentials.filter(
      (credential) =>
        credential.status === 'active' && new Date(credential.expires_at).getTime() > Date.now(),
    );
    const original = credentials.find((credential) => credential.id === created.credential.credentialId);
    expect(replacement.token).not.toBe(created.token);
    expect(original).toMatchObject({
      status: 'expired',
      active_slot_key: `${created.credential.credentialId}:inactive`,
    });
    expect(live.length).toBeLessThanOrEqual(2);
    expect(new Set(live.map((credential) => credential.active_slot_key)).size).toBe(live.length);
  });

  it('enforces a reduced active credential cap across existing slot layouts', async () => {
    const instance = await createManagedInstance({ maxActiveCredentials: 2 });
    const created = await instance.create();
    const body = {
      connectionId: created.connection.connectionId,
      provisioningDomainId: 'organization-acme',
      actorId: 'admin-acme',
      scopes: ALL_SCOPES,
      expiresAt: new Date(Date.now() + DAY),
    };
    const second = await instance.api.rotateSCIMManagedCredential({ body });
    const database = testDatabase();
    const move = database.prepare('UPDATE scim_managed_credential SET active_slot_key = ? WHERE id = ?');
    await database.batch([
      move.bind(`${created.connection.connectionId}:active:3`, created.credential.credentialId),
      move.bind(`${created.connection.connectionId}:active:4`, second.credential.credentialId),
    ]);
    await expect(instance.api.rotateSCIMManagedCredential({ body })).rejects.toMatchObject({
      statusCode: 409,
      message: 'Managed SCIM connection has the maximum number of active credentials',
    });
    expect(
      (await rows<{ status: string }>('scim_managed_credential')).filter(({ status }) => status === 'active'),
    ).toHaveLength(2);
  });

  it('rejects unsafe managed catalog configuration before startup', () => {
    const database = testDatabase();
    expect(() => scimD1({ database, managedConnections: { credentialHashSecret: 'too-short' } })).toThrow(
      'SCIM managed credentialHashSecret must contain at least 32 characters.',
    );
    expect(() =>
      scimD1({
        database,
        managedConnections: { credentialHashSecret: HASH_SECRET, maxActiveCredentials: 0 },
      }),
    ).toThrow('SCIM managed maxActiveCredentials must be an integer between 1 and 100.');
    expect(() =>
      scimD1({
        database,
        managedConnections: { credentialHashSecret: HASH_SECRET, lastUsedWriteIntervalSeconds: -1 },
      }),
    ).toThrow('SCIM managed lastUsedWriteIntervalSeconds must be a non-negative integer.');
  });
});
