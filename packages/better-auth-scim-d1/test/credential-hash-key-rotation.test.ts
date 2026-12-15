// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMCredentialHashOptions } from '../src/configuration.ts';
import { parseManagedHashVersion, signManagedToken } from '../src/credential-hash-keys.ts';
import { countSCIMManagedCredentialKeyVersions } from '../src/managed-credential-key-usage.ts';
import { resolveManagedConnectionOptions, verifyManagedSCIMBearerToken } from '../src/managed-credentials.ts';
import { scimD1 } from '../src/scim-d1.ts';
import { resolveSCIMD1TableNames } from '../src/tables.ts';
import { ALL_SCOPES, HASH_SECRET } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import {
  createManagedApi,
  createManagedInstance,
  createManagedProbe,
  credentialRow,
  DAY,
} from './support/managed.ts';

const KEY_2 = 'managed-test-key-version-2-at-least-32-characters';
const KEY_3 = 'managed-test-key-version-3-at-least-32-characters';
const KEYS = { '1': HASH_SECRET, '2': KEY_2, '3': KEY_3 };
const ring = (currentVersion: number, keys: Record<string, string> = KEYS): SCIMCredentialHashOptions => ({
  credentialHashKeys: { currentVersion, keys },
});

describe('SCIM managed credential hash key rotation', () => {
  it('rehashes once under concurrent requests, and deployments on different current keys stay valid', async () => {
    const instance = await createManagedInstance();
    const created = await instance.create();
    const id = created.credential.credentialId;
    const onTwo = createManagedProbe(ring(2));
    const onThree = createManagedProbe(ring(3));

    const statuses = await Promise.all(
      Array.from(
        { length: 12 },
        async (_, index) => await (index % 2 === 0 ? onTwo : onThree)(created.token),
      ),
    );
    const row = await credentialRow(id);
    const keyVersion = parseManagedHashVersion(String(row?.['hash_version']));

    expect(statuses).toEqual(Array.from({ length: 12 }, () => 200));
    expect([2, 3]).toContain(keyVersion);
    expect(row?.['token_digest']).toBe(
      await signManagedToken(keyVersion === 2 ? KEY_2 : KEY_3, created.token),
    );
    expect(await createManagedProbe(ring(3))(created.token)).toBe(200);
    expect(await credentialRow(id)).toMatchObject({ hash_version: 'v1:k3' });
  });

  it('leaves a digest another request changed after it was read', async () => {
    const instance = await createManagedInstance();
    const created = await instance.create();
    const id = created.credential.credentialId;
    const database = testDatabase();
    const competingDigest = await signManagedToken(KEY_3, created.token);
    // Another request moves the digest to key 3 between this request's read and its rewrite. Only
    // prepare is used by verification.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const racing = {
      prepare(sql: string) {
        const statement = database.prepare(sql);
        if (!sql.includes('SET token_digest')) return statement;
        return {
          bind: (...values: unknown[]) => ({
            run: async () => {
              await database
                .prepare('UPDATE scim_managed_credential SET token_digest = ?, hash_version = ? WHERE id = ?')
                .bind(competingDigest, 'v1:k3', id)
                .run();
              return await statement.bind(...values).run();
            },
          }),
        };
      },
    } as unknown as D1Database;

    const verified = await verifyManagedSCIMBearerToken(
      { database: racing, tables: resolveSCIMD1TableNames() },
      created.token,
      resolveManagedConnectionOptions(ring(2)),
    );
    await verified?.recordUse();

    expect(verified?.principal).toMatchObject({ type: 'managed-bearer', credentialId: id });
    expect(await credentialRow(id)).toMatchObject({ hash_version: 'v1:k3', token_digest: competingDigest });
  });

  it('counts active, unexpired credentials by key version', async () => {
    const instance = await createManagedInstance({ hash: ring(1), maxActiveCredentials: 10 });
    const first = await instance.create();
    const body = {
      connectionId: first.connection.connectionId,
      provisioningDomainId: 'organization-acme',
      actorId: 'admin-acme',
      scopes: ALL_SCOPES,
      expiresAt: new Date(Date.now() + DAY),
    };
    await instance.api.rotateSCIMManagedCredential({ body });
    const expired = await instance.api.rotateSCIMManagedCredential({ body });
    await instance.database
      .prepare('UPDATE scim_managed_credential SET expires_at = ? WHERE id = ?')
      .bind(new Date(Date.now() - 1).toISOString(), expired.credential.credentialId)
      .run();

    const advanced = createManagedApi(ring(2), 10);
    await advanced.rotateSCIMManagedCredential({ body });
    const revoked = await advanced.rotateSCIMManagedCredential({ body });
    await advanced.revokeSCIMManagedCredential({
      body: { ...body, credentialId: revoked.credential.credentialId },
    });
    const unknown = await advanced.rotateSCIMManagedCredential({ body });
    await instance.database
      .prepare("UPDATE scim_managed_credential SET hash_version = 'v9' WHERE id = ?")
      .bind(unknown.credential.credentialId)
      .run();

    expect(await countSCIMManagedCredentialKeyVersions({ database: testDatabase() })).toEqual([
      { keyVersion: 1, credentials: 2 },
      { keyVersion: 2, credentials: 1 },
    ]);
    // Using the first token moves it to key 2.
    expect(await createManagedProbe(ring(2))(first.token)).toBe(200);
    expect(await countSCIMManagedCredentialKeyVersions({ database: testDatabase() })).toEqual([
      { keyVersion: 1, credentials: 1 },
      { keyVersion: 2, credentials: 2 },
    ]);
  });

  it('rejects unusable key configuration before startup', () => {
    const database = testDatabase();
    const fails = (managedConnections: unknown, message: string) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberately invalid options
      expect(() => scimD1({ database, managedConnections } as Parameters<typeof scimD1>[0])).toThrow(message);
    const exactlyOne = 'require exactly one of credentialHashSecret and credentialHashKeys';
    fails({}, exactlyOne);
    fails({ credentialHashSecret: HASH_SECRET, credentialHashKeys: ring(1).credentialHashKeys }, exactlyOne);
    fails(null, 'SCIM managedConnections must be an object.');
    fails({ credentialHashKeys: null }, 'must be an object with currentVersion and keys');
    fails({ credentialHashKeys: { currentVersion: 1 } }, 'keys must be an object of keys by version');
    fails({ credentialHashKeys: { currentVersion: 1, keys: [HASH_SECRET] } }, 'keys must be an object');
    for (const version of ['0', '01', '-1', 'one', '1.5', '99999999999999999999']) {
      fails(
        { credentialHashKeys: { currentVersion: 1, keys: { [version]: HASH_SECRET } } },
        'positive integers',
      );
    }
    fails(
      { credentialHashKeys: { currentVersion: 1, keys: { '1': HASH_SECRET, '2': 'too-short' } } },
      'must each contain at least 32 characters',
    );
    for (const currentVersion of [2, 0, 1.5, '1', undefined]) {
      fails(
        { credentialHashKeys: { currentVersion, keys: { '1': HASH_SECRET } } },
        'currentVersion must name a key',
      );
    }
    fails({ credentialHashKeys: { currentVersion: 1, keys: {} } }, 'currentVersion must name a key');
    expect(() =>
      scimD1({
        database,
        managedConnections: {
          credentialHashKeys: { currentVersion: 2, keys: { '1': HASH_SECRET, '2': KEY_2 } },
        },
      }),
    ).not.toThrow();
    // Properties a host stores beside the ring, such as when it last rotated, are ignored.
    const stored = { currentVersion: 1, keys: { '1': HASH_SECRET }, lastRotatedAt: new Date().toISOString() };
    expect(() => scimD1({ database, managedConnections: { credentialHashKeys: stored } })).not.toThrow();
  });
});
