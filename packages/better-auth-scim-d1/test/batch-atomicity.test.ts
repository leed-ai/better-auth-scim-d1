// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMIdentity, SCIMProjection } from '../src/hook-types.ts';
import { scimHeaders } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import {
  authorization,
  createIdentityFixture,
  expectSCIMError,
  PATCH_SCHEMA,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headers = authorization('connection-a-token');
const ada = { schemas: [USER_SCHEMA], userName: 'ada@example.com', externalId: 'directory-ada' };

/** Everything a SCIM create can write, counted. */
async function writtenRows() {
  return {
    users: (await persisted.users()).length,
    scimUsers: (await persisted.scimUsers()).length,
    subjects: (await persisted.scimSubjects()).length,
    connections: (await persisted.scimConnections()).length,
    guards: (await persisted.guards()).length,
  };
}
const NOTHING = { users: 0, scimUsers: 0, subjects: 0, connections: 0, guards: 0 };

async function createAuditTable(): Promise<void> {
  await testDatabase()
    .prepare(
      'CREATE TABLE scim_test_audit (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, active INTEGER NOT NULL)',
    )
    .run();
}

async function auditRows() {
  const { results } = await testDatabase().prepare('SELECT * FROM scim_test_audit ORDER BY rowid').all();
  return results;
}

describe('identity.resolveUser rejection', () => {
  it('answers a 403 SCIM error by default and writes nothing', async () => {
    const { request } = await createIdentityFixture({
      identity: { resolveUser: () => ({ action: 'reject', detail: 'This domain is not verified' }) },
    });
    const response = await request('/scim/v2/Users', {
      method: 'POST',
      headers: scimHeaders('connection-a-token'),
      body: JSON.stringify(ada),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('content-type')).toBe('application/scim+json');
    expect(await response.json()).toEqual({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
      status: '403',
      detail: 'This domain is not verified',
    });
    expect(await writtenRows()).toEqual(NOTHING);
  });

  it('answers the status and scimType the hook chose', async () => {
    const { api } = await createIdentityFixture({
      identity: {
        resolveUser: () => ({
          action: 'reject',
          status: 409,
          detail: 'Break-glass account',
          scimType: 'uniqueness',
        }),
      },
    });
    const body = await expectSCIMError(api.createSCIMUser({ body: ada, headers }), 409, 'uniqueness');
    expect(body['detail']).toBe('Break-glass account');
    expect(await writtenRows()).toEqual(NOTHING);
  });
});

describe('a failing request leaves nothing behind', () => {
  it('when the projection hook throws', async () => {
    const projection: SCIMProjection = {
      reconcileUser: () => {
        throw new Error('projection unavailable');
      },
    };
    const { api } = await createIdentityFixture({ projection });
    const body = await expectSCIMError(api.createSCIMUser({ body: ada, headers }), 500);
    expect(body['detail']).toBe('SCIM projection reconciliation failed');
    expect(await writtenRows()).toEqual(NOTHING);
  });

  it('when the identity hook returns something other than statements', async () => {
    const identity: SCIMIdentity = { reconcileUser: () => JSON.parse('[{"sql":"DELETE FROM user"}]') };
    const { api } = await createIdentityFixture({ identity });
    await expectSCIMError(api.createSCIMUser({ body: ada, headers }), 500);
    expect(await writtenRows()).toEqual(NOTHING);
  });

  it('when a hook statement fails in the batch', async () => {
    const identity: SCIMIdentity = {
      reconcileUser: (state, context) => [
        context.database.prepare('INSERT INTO no_such_table (id) VALUES (1)'),
      ],
    };
    const { api } = await createIdentityFixture({ identity });
    await expect(api.createSCIMUser({ body: ada, headers })).rejects.toThrow(/no such table/);
    expect(await writtenRows()).toEqual(NOTHING);
  });

  it('when a hook statement breaks a constraint on every attempt', async () => {
    const projection: SCIMProjection = {
      reconcileUser: (state, context) => [
        context.database
          .prepare('INSERT INTO scim_test_audit (id, user_id, active) VALUES (?, ?, 1)')
          .bind('fixed', state.userId),
        context.database
          .prepare('INSERT INTO scim_test_audit (id, user_id, active) VALUES (?, ?, 1)')
          .bind('fixed', state.userId),
      ],
    };
    const { api } = await createIdentityFixture({ projection });
    await createAuditTable();
    await expect(api.createSCIMUser({ body: ada, headers })).rejects.toMatchObject({ statusCode: 409 });
    expect(await writtenRows()).toEqual(NOTHING);
    expect(await auditRows()).toEqual([]);
  });

  it('when a later PATCH fails, the earlier committed state stays as it was', async () => {
    let failIdentity = false;
    const { api } = await createIdentityFixture({
      identity: {
        reconcileUser: (state, context) =>
          failIdentity ? [context.database.prepare('INSERT INTO no_such_table (id) VALUES (1)')] : [],
      },
    });
    const created = await api.createSCIMUser({ body: ada, headers });
    const before = {
      rows: await writtenRows(),
      users: await persisted.users(),
      scimUsers: await persisted.scimUsers(),
    };
    failIdentity = true;
    await expect(
      api.patchSCIMUser({
        params: { userId: created.id },
        body: { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: false }] },
        headers,
      }),
    ).rejects.toThrow(/no such table/);
    expect({
      rows: await writtenRows(),
      users: await persisted.users(),
      scimUsers: await persisted.scimUsers(),
    }).toEqual(before);
  });
});

describe('statements hooks return', () => {
  it('commit in the same batch as the SCIM change, and only with it', async () => {
    let failIdentity = false;
    const projection: SCIMProjection = {
      reconcileUser: (state, context) => [
        context.database
          .prepare('INSERT INTO scim_test_audit (id, user_id, active) VALUES (?, ?, ?)')
          .bind(crypto.randomUUID(), state.userId, state.active ? 1 : 0),
      ],
    };
    const identity: SCIMIdentity = {
      reconcileUser: () => {
        if (failIdentity) throw new Error('identity unavailable');
      },
    };
    const { api } = await createIdentityFixture({ projection, identity });
    await createAuditTable();
    const created = await api.createSCIMUser({ body: ada, headers });
    const [user] = await persisted.users();
    expect(await auditRows()).toEqual([expect.objectContaining({ user_id: user?.['id'], active: 1 })]);

    await api.patchSCIMUser({
      params: { userId: created.id },
      body: { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: false }] },
      headers,
    });
    expect((await auditRows()).map((row) => row['active'])).toEqual([1, 0]);

    failIdentity = true;
    await expectSCIMError(
      api.patchSCIMUser({
        params: { userId: created.id },
        body: { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: true }] },
        headers,
      }),
      500,
    );
    expect((await auditRows()).map((row) => row['active'])).toEqual([1, 0]);
    expect((await persisted.scimUsers())[0]?.active).toBe(false);
  });
});
