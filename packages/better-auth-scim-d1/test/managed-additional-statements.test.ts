// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMManagedChange } from '../src/managed-credential-requests.ts';
import { SCIMAdditionalStatementsError } from '../src/request-plan.ts';
import { ALL_SCOPES, rows } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { createManagedInstance, DAY } from './support/managed.ts';

interface AuditRow {
  action: string;
  connection_id: string;
  credential_id: string;
  actor_id: string;
  at: string;
}

/** A managed instance with a host audit table, and a function writing one audit row per change. */
async function createAuditedInstance() {
  const instance = await createManagedInstance();
  const database = testDatabase();
  await database
    .prepare(
      'CREATE TABLE host_audit (action TEXT NOT NULL, connection_id TEXT NOT NULL, credential_id TEXT NOT NULL, actor_id TEXT NOT NULL, at TEXT NOT NULL)',
    )
    .run();
  const changes: SCIMManagedChange[] = [];
  const audit = (change: SCIMManagedChange, context: { readonly database: D1Database }) => {
    changes.push(change);
    return [
      context.database
        .prepare(
          'INSERT INTO host_audit (action, connection_id, credential_id, actor_id, at) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(
          change.operation,
          change.connectionId,
          change.credentialId,
          change.actorId,
          change.now.toISOString(),
        ),
    ];
  };
  const failing = () => [database.prepare('INSERT INTO missing_audit_table (x) VALUES (1)')];
  return { ...instance, audit, failing, changes };
}

const policy = () => ({ scopes: ALL_SCOPES, expiresAt: new Date(Date.now() + DAY) });

describe('additionalStatements on the managed connection endpoints', () => {
  it('commits the caller statements with create, rotate and revoke, given the generated ids', async () => {
    const { api, create, audit, changes } = await createAuditedInstance();
    const created = await create({ actorId: 'admin-1', additionalStatements: audit });
    const { connectionId } = created.connection;
    const provisioningDomainId = created.connection.provisioningDomainId;
    expect(changes[0]).toEqual({
      operation: 'create',
      connectionId,
      credentialId: created.credential.credentialId,
      provisioningDomainId,
      actorId: 'admin-1',
      now: expect.any(Date),
    });
    const rotated = await api.rotateSCIMManagedCredential({
      body: {
        connectionId,
        provisioningDomainId,
        actorId: 'admin-2',
        ...policy(),
        additionalStatements: [
          testDatabase()
            .prepare(
              "INSERT INTO host_audit (action, connection_id, credential_id, actor_id, at) VALUES ('rotate', ?, 'static', 'admin-2', 'now')",
            )
            .bind(connectionId),
        ],
      },
    });
    await api.revokeSCIMManagedCredential({
      body: {
        connectionId,
        provisioningDomainId,
        credentialId: created.credential.credentialId,
        actorId: 'admin-3',
        additionalStatements: audit,
      },
    });
    // Revoking it again changes nothing, so nothing is committed with it.
    await api.revokeSCIMManagedCredential({
      body: {
        connectionId,
        provisioningDomainId,
        credentialId: created.credential.credentialId,
        actorId: 'admin-3',
        additionalStatements: audit,
      },
    });
    expect(await rows<AuditRow>('host_audit')).toEqual([
      expect.objectContaining({
        action: 'create',
        connection_id: connectionId,
        credential_id: created.credential.credentialId,
      }),
      expect.objectContaining({ action: 'rotate', connection_id: connectionId, credential_id: 'static' }),
      expect.objectContaining({
        action: 'revoke',
        credential_id: created.credential.credentialId,
        actor_id: 'admin-3',
      }),
    ]);
    expect(rotated.credential.credentialId).not.toBe(created.credential.credentialId);
  });

  it('rolls the change back when a caller statement fails', async () => {
    const { api, create, failing } = await createAuditedInstance();
    await expect(create({ additionalStatements: failing })).rejects.toThrow(/missing_audit_table/);
    expect(await rows('scim_managed_connection')).toEqual([]);
    expect(await rows('scim_managed_credential')).toEqual([]);

    const created = await create();
    const { connectionId, provisioningDomainId } = created.connection;
    await expect(
      api.rotateSCIMManagedCredential({
        body: {
          connectionId,
          provisioningDomainId,
          actorId: 'admin',
          ...policy(),
          additionalStatements: failing,
        },
      }),
    ).rejects.toThrow(/missing_audit_table/);
    await expect(
      api.revokeSCIMManagedCredential({
        body: {
          connectionId,
          provisioningDomainId,
          credentialId: created.credential.credentialId,
          actorId: 'admin',
          additionalStatements: failing,
        },
      }),
    ).rejects.toThrow(/missing_audit_table/);
    expect(await rows('scim_managed_credential')).toEqual([expect.objectContaining({ status: 'active' })]);
    expect(await rows('scim_managed_connection_event')).toHaveLength(2);
  });

  it('refuses additionalStatements that are not prepared statements', async () => {
    const { create } = await createAuditedInstance();
    await expect(create({ additionalStatements: ['DELETE FROM user'] })).rejects.toThrow(
      /additionalStatements/,
    );
    await expect(create({ additionalStatements: () => ['DELETE FROM user'] })).rejects.toThrow(
      /additionalStatements/,
    );
    expect(await rows('scim_managed_connection')).toEqual([]);
  });

  it('reports a constraint violation in the caller statements as such, without retrying', async () => {
    const { api, create } = await createAuditedInstance();
    const database = testDatabase();
    await database.prepare('CREATE TABLE host_key (key TEXT PRIMARY KEY)').run();
    await database.prepare("INSERT INTO host_key (key) VALUES ('taken')").run();
    let calls = 0;
    const duplicate = () => {
      calls += 1;
      return [database.prepare("INSERT INTO host_key (key) VALUES ('taken')")];
    };
    const failure: unknown = await create({ additionalStatements: duplicate }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(SCIMAdditionalStatementsError);
    expect(failure).toMatchObject({
      message: expect.stringMatching(/UNIQUE constraint failed: host_key\.key/),
    });
    expect(calls).toBe(1);
    expect(await rows('scim_managed_connection')).toEqual([]);

    const created = await create();
    const { connectionId, provisioningDomainId } = created.connection;
    calls = 0;
    await expect(
      api.rotateSCIMManagedCredential({
        body: {
          connectionId,
          provisioningDomainId,
          actorId: 'admin',
          ...policy(),
          additionalStatements: duplicate,
        },
      }),
    ).rejects.toBeInstanceOf(SCIMAdditionalStatementsError);
    expect(calls).toBe(1);
    expect(await rows('scim_managed_credential')).toHaveLength(1);
    expect(await rows('host_key')).toEqual([{ key: 'taken' }]);
  });
});
