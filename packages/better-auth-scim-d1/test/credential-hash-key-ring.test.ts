// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMCredentialHashOptions } from '../src/configuration.ts';
import { signManagedToken } from '../src/credential-hash-keys.ts';
import { HASH_SECRET } from './support/auth.ts';
import { createManagedInstance, createManagedProbe, credentialRow, DAY } from './support/managed.ts';

const KEY_2 = 'managed-test-key-version-2-at-least-32-characters';
const KEY_3 = 'managed-test-key-version-3-at-least-32-characters';

const ring = (currentVersion: number, keys: Record<string, string>): SCIMCredentialHashOptions => ({
  credentialHashKeys: { currentVersion, keys },
});

const stored = async (credentialId: string) => {
  const row = await credentialRow(credentialId);
  return { hashVersion: row?.['hash_version'], tokenDigest: row?.['token_digest'] };
};

describe('SCIM managed credential hash key ring', () => {
  it('treats a single secret and a ring of one at version 1 as the same key', async () => {
    const instance = await createManagedInstance({ hash: ring(1, { '1': HASH_SECRET }) });
    const created = await instance.create();
    const id = created.credential.credentialId;

    expect(await stored(id)).toEqual({
      hashVersion: 'v1',
      tokenDigest: await signManagedToken(HASH_SECRET, created.token),
    });
    expect((await instance.probe(created.token)).status).toBe(200);
    expect(await createManagedProbe({ credentialHashSecret: HASH_SECRET })(created.token)).toBe(200);
    expect(await stored(id)).toMatchObject({ hashVersion: 'v1' });
  });

  it('verifies a v1 digest made with a single secret as key version 1 and moves it to the current key', async () => {
    const instance = await createManagedInstance();
    const created = await instance.create();
    const id = created.credential.credentialId;
    const before = await stored(id);
    const advanced = createManagedProbe(ring(2, { '1': HASH_SECRET, '2': KEY_2 }));

    expect(before).toEqual({
      hashVersion: 'v1',
      tokenDigest: await signManagedToken(HASH_SECRET, created.token),
    });
    expect(await advanced(created.token)).toBe(200);
    expect(await stored(id)).toEqual({
      hashVersion: 'v1:k2',
      tokenDigest: await signManagedToken(KEY_2, created.token),
    });
    expect(await advanced(created.token)).toBe(200);
    // A deployment without key 2 can no longer read the digest, and refuses rather than guessing.
    expect((await instance.probe(created.token)).status).toBe(401);
  });

  it('moves a digest forward on each advance and drops nothing it still needs', async () => {
    const instance = await createManagedInstance({ hash: ring(1, { '1': HASH_SECRET, '2': KEY_2 }) });
    const created = await instance.create();
    const id = created.credential.credentialId;

    expect(await createManagedProbe(ring(2, { '1': HASH_SECRET, '2': KEY_2 }))(created.token)).toBe(200);
    expect(await stored(id)).toMatchObject({ hashVersion: 'v1:k2' });
    expect(await createManagedProbe(ring(3, { '2': KEY_2, '3': KEY_3 }))(created.token)).toBe(200);
    expect(await stored(id)).toEqual({
      hashVersion: 'v1:k3',
      tokenDigest: await signManagedToken(KEY_3, created.token),
    });
    expect(await createManagedProbe(ring(3, { '3': KEY_3 }))(created.token)).toBe(200);
  });

  it('never rewrites the digest for a token that does not match it', async () => {
    const instance = await createManagedInstance();
    const created = await instance.create();
    const id = created.credential.credentialId;
    const before = await stored(id);
    const forged = `${id}.${'x'.repeat(48)}`;

    expect(await createManagedProbe(ring(2, { '1': HASH_SECRET, '2': KEY_2 }))(forged)).toBe(401);
    expect(await stored(id)).toEqual(before);
  });

  it('refuses a token whose digest names a key version missing from the ring, and leaves it stored', async () => {
    const instance = await createManagedInstance({ hash: ring(2, { '1': HASH_SECRET, '2': KEY_2 }) });
    const created = await instance.create();
    const id = created.credential.credentialId;
    const before = await stored(id);

    expect(before.hashVersion).toBe('v1:k2');
    expect(await createManagedProbe(ring(3, { '1': HASH_SECRET, '3': KEY_3 }))(created.token)).toBe(401);
    expect(await createManagedProbe({ credentialHashSecret: HASH_SECRET })(created.token)).toBe(401);
    expect(await stored(id)).toEqual(before);

    for (const hashVersion of ['v2', 'v1:k0', 'v1:k02', 'v1:2', '']) {
      await instance.database
        .prepare('UPDATE scim_managed_credential SET hash_version = ? WHERE id = ?')
        .bind(hashVersion, id)
        .run();
      expect((await instance.probe(created.token)).status).toBe(401);
      expect(await stored(id)).toMatchObject({ hashVersion });
    }
  });

  it('issues and rotates tokens with the current key only', async () => {
    const instance = await createManagedInstance({
      hash: ring(3, { '1': HASH_SECRET, '2': KEY_2, '3': KEY_3 }),
    });
    const created = await instance.create();
    const rotated = await instance.api.rotateSCIMManagedCredential({
      body: {
        connectionId: created.connection.connectionId,
        provisioningDomainId: 'organization-acme',
        actorId: 'admin-acme',
        scopes: ['scim.users.read'],
        expiresAt: new Date(Date.now() + DAY),
      },
    });

    expect(await stored(created.credential.credentialId)).toEqual({
      hashVersion: 'v1:k3',
      tokenDigest: await signManagedToken(KEY_3, created.token),
    });
    expect(await stored(rotated.credential.credentialId)).toEqual({
      hashVersion: 'v1:k3',
      tokenDigest: await signManagedToken(KEY_3, rotated.token),
    });
    expect((await instance.probe(rotated.token)).status).toBe(200);
    expect(await createManagedProbe(ring(3, { '3': KEY_3 }))(created.token)).toBe(200);
  });
});
