// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-connections.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMConnectionOptions } from '../src/configuration.ts';
import { createTestAuth, rows } from './support/auth.ts';
import {
  CONTRACT_LIST_SCHEMA,
  CONTRACT_PATCH_SCHEMA,
  CONTRACT_USER_SCHEMA,
} from './support/contract-http.ts';
import { persisted } from './support/persisted.ts';

const WORKFORCE: SCIMConnectionOptions = {
  id: 'workforce',
  credentials: [{ type: 'bearer', id: 'test-scim-token', token: 'test-scim-token' }],
};
const headers = { authorization: 'Bearer test-scim-token' };

async function scimUser(id: string) {
  return (await persisted.scimUsers()).find((row) => row.id === id);
}

describe('SCIM connection provisioning', () => {
  it('provisions a connection-owned SCIM resource without an organization or account', async () => {
    const { api } = await createTestAuth({ connections: [WORKFORCE] });
    const created = await api.createSCIMUser({
      body: {
        schemas: [CONTRACT_USER_SCHEMA],
        userName: 'ada@example.com',
        name: { formatted: 'Ada Lovelace' },
      },
      headers,
    });
    const retrieved = await api.getSCIMUser({ params: { userId: created.id }, headers });
    const stored = await scimUser(created.id);
    expect(retrieved).toMatchObject({ id: created.id, userName: 'ada@example.com' });
    expect(stored).toMatchObject({ id: created.id, connectionId: 'workforce', userId: expect.any(String) });
    expect(created.id).not.toBe(stored?.userId);
    expect(await rows('account')).toHaveLength(0);
  });

  it('deactivates a SCIM User without deleting the global Better Auth User', async () => {
    const { api } = await createTestAuth({ connections: [WORKFORCE] });
    const created = await api.createSCIMUser({
      body: { schemas: [CONTRACT_USER_SCHEMA], userName: 'grace@example.com' },
      headers,
    });
    await api.patchSCIMUser({
      params: { userId: created.id },
      body: {
        schemas: [CONTRACT_PATCH_SCHEMA],
        Operations: [{ op: 'replace', path: 'active', value: false }],
      },
      headers,
    });
    const retrieved = await api.getSCIMUser({ params: { userId: created.id }, headers });
    const stored = await scimUser(created.id);
    expect(retrieved.active).toBe(false);
    expect(stored?.active).toBe(false);
    expect((await persisted.users()).some((user) => user['id'] === stored?.userId)).toBe(true);
  });

  it('lists only SCIM Users owned by the authenticated connection', async () => {
    const { api } = await createTestAuth({
      connections: [
        { id: 'workforce-a', credentials: [{ type: 'bearer', id: 'a', token: 'connection-a-token' }] },
        { id: 'workforce-b', credentials: [{ type: 'bearer', id: 'b', token: 'connection-b-token' }] },
      ],
    });
    const connectionAHeaders = { authorization: 'Bearer connection-a-token' };
    const connectionAUser = await api.createSCIMUser({
      body: { schemas: [CONTRACT_USER_SCHEMA], userName: 'ada@connection-a.test' },
      headers: connectionAHeaders,
    });
    const connectionBUser = await api.createSCIMUser({
      body: { schemas: [CONTRACT_USER_SCHEMA], userName: 'grace@connection-b.test' },
      headers: { authorization: 'Bearer connection-b-token' },
    });
    const listed = await api.listSCIMUsers({ headers: connectionAHeaders });
    expect(listed.totalResults).toBe(1);
    expect(listed.Resources).toEqual([expect.objectContaining({ id: connectionAUser.id })]);
    expect(listed.Resources).not.toContainEqual(expect.objectContaining({ id: connectionBUser.id }));
  });

  it('replaces a SCIM User while preserving its connection-owned identity', async () => {
    const { api } = await createTestAuth({ connections: [WORKFORCE] });
    const created = await api.createSCIMUser({
      body: {
        schemas: [CONTRACT_USER_SCHEMA],
        userName: 'ada@example.com',
        name: { formatted: 'Ada Lovelace' },
        externalId: 'directory-user-1',
      },
      headers,
    });
    const original = await scimUser(created.id);
    if (!original) throw new Error('Expected a SCIM User link');
    const replaced = await api.replaceSCIMUser({
      params: { userId: created.id },
      body: {
        schemas: [CONTRACT_USER_SCHEMA],
        userName: 'augusta@example.com',
        name: { formatted: 'Augusta Ada King' },
        externalId: 'directory-user-2',
        active: false,
      },
      headers,
    });
    const retrieved = await api.getSCIMUser({ params: { userId: created.id }, headers });
    expect(replaced.id).toBe(created.id);
    expect(retrieved).toMatchObject({
      id: created.id,
      userName: 'augusta@example.com',
      name: { formatted: 'Augusta Ada King' },
      externalId: 'directory-user-2',
      active: false,
      emails: [{ primary: true, value: 'augusta@example.com' }],
    });
    expect(await scimUser(created.id)).toMatchObject({
      id: created.id,
      connectionId: 'workforce',
      userId: original.userId,
      userName: 'augusta@example.com',
      externalId: 'directory-user-2',
      active: false,
    });
    expect(await rows('account')).toHaveLength(0);
  });

  it('deletes only the SCIM User link and preserves the Better Auth User', async () => {
    const { api } = await createTestAuth({ connections: [WORKFORCE] });
    const created = await api.createSCIMUser({
      body: { schemas: [CONTRACT_USER_SCHEMA], userName: 'katherine@example.com' },
      headers,
    });
    const link = await scimUser(created.id);
    if (!link) throw new Error('Expected a SCIM User link');
    await api.deleteSCIMUser({ params: { userId: created.id }, headers });
    expect(await scimUser(created.id)).toBeUndefined();
    await expect(api.getSCIMUser({ params: { userId: created.id }, headers })).rejects.toThrowError(
      expect.objectContaining({
        message: 'SCIM User not found',
        body: {
          detail: 'SCIM User not found',
          schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
          status: '404',
        },
      }),
    );
    expect((await persisted.users()).some((user) => user['id'] === link.userId)).toBe(true);
    expect(await rows('account')).toHaveLength(0);
  });

  it('filters and paginates the connection-owned User collection', async () => {
    const { api } = await createTestAuth({ connections: [WORKFORCE] });
    for (const userName of ['ada@example.com', 'grace@example.com', 'katherine@example.com']) {
      await api.createSCIMUser({ body: { schemas: [CONTRACT_USER_SCHEMA], userName }, headers });
    }
    const second = (await persisted.scimUsers()).find((row) => row.userName === 'grace@example.com');
    const existingMatch = await api.listSCIMUsers({
      query: { filter: 'userName eq "grace@example.com"' },
      headers,
    });
    const nonexistentMatch = await api.listSCIMUsers({
      query: { filter: 'userName eq "missing@example.com"' },
      headers,
    });
    const secondPage = await api.listSCIMUsers({ query: { startIndex: 2, count: 1 }, headers });
    const ordered = await rows<{ id: string; order_key: string }>('scim_user');
    const expectedSecondPageId = ordered.toSorted((left, right) =>
      left.order_key.localeCompare(right.order_key),
    )[1]?.id;
    expect(existingMatch).toMatchObject({ totalResults: 1, startIndex: 1, itemsPerPage: 1 });
    expect(existingMatch.Resources.map((user) => user.id)).toEqual([second?.id]);
    expect(nonexistentMatch).toEqual({
      schemas: [CONTRACT_LIST_SCHEMA],
      totalResults: 0,
      startIndex: 1,
      itemsPerPage: 0,
      Resources: [],
    });
    expect(secondPage).toMatchObject({ totalResults: 3, startIndex: 2, itemsPerPage: 1 });
    expect(secondPage.Resources.map((user) => user.id)).toEqual([expectedSecondPageId]);
    expect(new Set(ordered.map((user) => user.order_key)).size).toBe(3);
  });
});
