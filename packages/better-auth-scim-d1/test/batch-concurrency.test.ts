// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMIdentity } from '../src/hook-types.ts';
import {
  authorization,
  CONNECTION_A,
  CONNECTION_B,
  createIdentityFixture,
  PATCH_SCHEMA,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headers = authorization('connection-a-token');

/** Links an incoming User to the Better Auth user that already has its email, or creates one. */
const linkByEmail: SCIMIdentity = {
  async resolveUser(input, context) {
    const existing = await context.database
      .prepare('SELECT id FROM "user" WHERE email = ?')
      .bind(input.resource.primaryEmail.toLowerCase())
      .first<{ id: string }>();
    return existing ? { action: 'link', userId: existing.id, profile: 'preserve' } : { action: 'create' };
  },
};

function statusOf(result: PromiseSettledResult<unknown>): number {
  if (result.status === 'fulfilled') return 200;
  const reason: unknown = result.reason;
  return typeof reason === 'object' &&
    reason !== null &&
    'statusCode' in reason &&
    typeof reason.statusCode === 'number'
    ? reason.statusCode
    : 500;
}

function scimTypeOf(result: PromiseSettledResult<unknown>): unknown {
  if (result.status === 'fulfilled') return undefined;
  const reason: unknown = result.reason;
  if (typeof reason !== 'object' || reason === null || !('body' in reason)) return undefined;
  const body: unknown = reason.body;
  return typeof body === 'object' && body !== null && 'scimType' in body ? body.scimType : undefined;
}

describe('parallel requests for the same person from one connection', () => {
  it('create one Better Auth user and one link; the others answer uniqueness', async () => {
    const { api } = await createIdentityFixture();
    const results = await Promise.allSettled(
      Array.from(
        { length: 5 },
        async () =>
          await api.createSCIMUser({
            body: {
              schemas: [USER_SCHEMA],
              userName: 'ada@example.com',
              externalId: 'directory-ada',
              emails: [{ value: 'ada@example.com', primary: true }],
            },
            headers,
          }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected.map((result) => [statusOf(result), scimTypeOf(result)])).toEqual(
      Array.from({ length: 4 }, () => [409, 'uniqueness']),
    );
    expect(await persisted.users()).toHaveLength(1);
    expect(await persisted.scimUsers()).toHaveLength(1);
    expect(await persisted.scimSubjects()).toHaveLength(1);
    expect(await persisted.scimConnections()).toHaveLength(1);
    expect(await persisted.guards()).toEqual([]);
  });

  it('converge parallel PUT and PATCH updates on one user, one link and a consistent profile', async () => {
    const { api } = await createIdentityFixture();
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'grace@example.com', displayName: 'Grace' },
      headers,
    });
    const names = ['Grace A', 'Grace B', 'Grace C', 'Grace D'];
    const results = await Promise.allSettled(
      names.map(async (displayName, index) =>
        index % 2 === 0
          ? await api.replaceSCIMUser({
              params: { userId: created.id },
              body: { schemas: [USER_SCHEMA], userName: 'grace@example.com', displayName },
              headers,
            })
          : await api.patchSCIMUser({
              params: { userId: created.id },
              body: {
                schemas: [PATCH_SCHEMA],
                Operations: [{ op: 'replace', path: 'displayName', value: displayName }],
              },
              headers,
            }),
      ),
    );
    expect(results.every((result) => [200, 409].includes(statusOf(result)))).toBe(true);
    const committed = names.filter((_, index) => results[index]?.status === 'fulfilled');
    expect(committed.length).toBeGreaterThan(0);
    const [scimUser] = await persisted.scimUsers();
    const users = await persisted.users();
    expect(await persisted.scimUsers()).toHaveLength(1);
    expect(users).toHaveLength(1);
    expect(committed).toContain(scimUser?.displayName);
    expect(users[0]?.['name']).toBe(scimUser?.displayName);
    expect(await persisted.guards()).toEqual([]);
  });

  it('leave one Better Auth user when different userNames resolve to the same email', async () => {
    const { api } = await createIdentityFixture({
      connections: [CONNECTION_A, CONNECTION_B],
      identity: linkByEmail,
    });
    const results = await Promise.allSettled(
      ['ada.one', 'ada.two', 'ada.three'].map(
        async (userName) =>
          await api.createSCIMUser({
            body: { schemas: [USER_SCHEMA], userName, emails: [{ value: 'ada@example.com', primary: true }] },
            headers,
          }),
      ),
    );
    // One connection provisions a Better Auth user once: the later links answer uniqueness.
    expect(
      results
        .map((result) => [statusOf(result), scimTypeOf(result)])
        .toSorted((left, right) => String(left).localeCompare(String(right))),
    ).toEqual([
      [200, undefined],
      [409, 'uniqueness'],
      [409, 'uniqueness'],
    ]);
    expect(await persisted.users()).toHaveLength(1);
    expect(await persisted.scimUsers()).toHaveLength(1);
    expect(await persisted.guards()).toEqual([]);
  });

  it('link sources from two connections to the one Better Auth user their shared email resolves to', async () => {
    const { api } = await createIdentityFixture({
      connections: [CONNECTION_A, CONNECTION_B],
      identity: linkByEmail,
    });
    const results = await Promise.allSettled(
      [headers, authorization('connection-b-token')].map(
        async (connectionHeaders, index) =>
          await api.createSCIMUser({
            body: {
              schemas: [USER_SCHEMA],
              userName: `ada.${index}`,
              emails: [{ value: 'ada@example.com', primary: true }],
            },
            headers: connectionHeaders,
          }),
      ),
    );
    expect(results.map(statusOf)).toEqual([200, 200]);
    const users = await persisted.users();
    expect(users).toHaveLength(1);
    const links = await persisted.scimUsers();
    expect(links).toHaveLength(2);
    expect(new Set(links.map((link) => link.userId))).toEqual(new Set([users[0]?.['id']]));
    expect(await persisted.scimSubjects()).toHaveLength(1);
    expect(await persisted.guards()).toEqual([]);
  });
});
