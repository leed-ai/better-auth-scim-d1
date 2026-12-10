// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-identity-resolution.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { acquireActiveSCIMUserLink, isSCIMActiveUserLinkConflict } from '../src/active-user-link.ts';
import { createTestAuth, rows, scimHeaders } from './support/auth.ts';
import { testDatabase } from './support/database.ts';

const TOKEN = 'link-token';
const reference = { connectionId: 'workforce', externalId: 'directory-ada' };

async function setUp() {
  const instance = await createTestAuth({
    connections: [{ id: 'workforce', credentials: [{ type: 'bearer', id: 'link', token: TOKEN }] }],
  });
  const database = testDatabase();
  await database.prepare('CREATE TABLE sign_in_log (user_id TEXT NOT NULL)').run();
  const send = async (method: string, path: string, body: unknown) =>
    await instance.request(`/scim/v2${path}`, {
      method,
      headers: scimHeaders(TOKEN),
      body: JSON.stringify(body),
    });
  const created = await send('POST', '/Users', {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
    userName: 'ada@example.com',
    externalId: reference.externalId,
  });
  const { id } = await created.json<{ id: string }>();
  const signIn = (userId: string) =>
    database.prepare('INSERT INTO sign_in_log (user_id) VALUES (?)').bind(userId);
  return { database, send, id, signIn };
}

describe('acquireActiveSCIMUserLink', () => {
  it('returns the exact active link, whose statements commit with the caller batch', async () => {
    const { database, id, signIn } = await setUp();
    const link = await acquireActiveSCIMUserLink(reference, { database });
    expect(link).toMatchObject({ scimUserId: id });
    if (!link) throw new Error('expected a link');
    await database.batch([...link.statements, signIn(link.userId)]);
    expect(await rows('sign_in_log')).toEqual([{ user_id: link.userId }]);
    expect(await rows('scim_request_guard')).toEqual([]);
    expect(
      await acquireActiveSCIMUserLink({ ...reference, externalId: 'DIRECTORY-ADA' }, { database }),
    ).toBeNull();
    expect(await acquireActiveSCIMUserLink({ ...reference, connectionId: 'other' }, { database })).toBeNull();
  });

  it('rolls the caller batch back when the link changed after it was acquired', async () => {
    const { database, send, id, signIn } = await setUp();
    const link = await acquireActiveSCIMUserLink(reference, { database });
    if (!link) throw new Error('expected a link');
    const patched = await send('PATCH', `/Users/${id}`, {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [{ op: 'replace', path: 'displayName', value: 'Ada L' }],
    });
    expect(patched.status).toBe(200);
    const error: unknown = await database
      .batch([...link.statements, signIn(link.userId)])
      .catch((caught: unknown) => caught);
    expect(isSCIMActiveUserLinkConflict(error)).toBe(true);
    expect(await rows('sign_in_log')).toEqual([]);
    expect(await acquireActiveSCIMUserLink(reference, { database })).toMatchObject({ scimUserId: id });
  });

  it('finds no link for an inactive or deleted SCIM User', async () => {
    const { database, send, id } = await setUp();
    await send('PATCH', `/Users/${id}`, {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [{ op: 'replace', path: 'active', value: false }],
    });
    expect(await acquireActiveSCIMUserLink(reference, { database })).toBeNull();
    await send('DELETE', `/Users/${id}`, undefined);
    expect(await acquireActiveSCIMUserLink(reference, { database })).toBeNull();
  });
});
