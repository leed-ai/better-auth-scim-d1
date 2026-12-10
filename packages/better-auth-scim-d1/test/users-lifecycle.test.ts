// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth, rows, scimHeaders } from './support/auth.ts';

const TOKEN = 'lifecycle-token';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

async function setUp() {
  const instance = await createTestAuth({
    connections: [
      {
        id: 'workforce',
        provisioningDomainId: 'acme',
        credentials: [{ type: 'bearer', id: 't', token: TOKEN }],
      },
    ],
  });
  const send = async (method: string, path: string, body?: unknown) =>
    await instance.request(`/scim/v2${path}`, {
      method,
      headers: scimHeaders(TOKEN),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { ...instance, send };
}

describe('SCIM User lifecycle', () => {
  it('creates, reads, filters, patches, replaces and deletes a User', async () => {
    const { send, context } = await setUp();
    const created = await send('POST', '/Users', {
      schemas: [USER_SCHEMA],
      userName: 'Ada@Example.com',
      externalId: 'ext-ada',
      name: { givenName: 'Ada', familyName: 'Lovelace' },
      emails: [{ value: 'ada@example.com', type: 'work', primary: true }],
    });
    const body = await created.json<Record<string, unknown>>();
    expect({ status: created.status, body }).toMatchObject({ status: 201 });
    expect(created.headers.get('content-type')).toBe('application/scim+json');
    const id = String(body['id']);
    const betterAuthUser = await context.internalAdapter.findUserByEmail('ada@example.com');
    expect(betterAuthUser?.user.name).toBe('Ada Lovelace');

    const fetched = await send('GET', `/Users/${id}`);
    expect(await fetched.json()).toMatchObject({ id, userName: 'Ada@Example.com', active: true });

    for (const filter of [
      'userName eq "ada@example.com"',
      'userName sw "ADA"',
      'emails.value co "example"',
      'externalId eq "ext-ada" or userName eq "nobody"',
      'displayName co "love" and not (userName eq "x")',
      'externalId pr',
    ]) {
      const listed = await send('GET', `/Users?filter=${encodeURIComponent(filter)}`);
      expect([filter, (await listed.json<{ totalResults: number }>()).totalResults]).toEqual([filter, 1]);
    }
    const none = await send('GET', `/Users?filter=${encodeURIComponent('emails.value ew "other.com"')}`);
    expect(await none.json()).toMatchObject({ totalResults: 0 });

    const patched = await send('PATCH', `/Users/${id}`, {
      schemas: [PATCH_SCHEMA],
      Operations: [{ op: 'Replace', path: 'active', value: 'False' }],
    });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({ active: false });

    const replaced = await send('PUT', `/Users/${id}`, {
      schemas: [USER_SCHEMA],
      userName: 'ada@example.com',
      externalId: 'ext-ada',
      displayName: 'Countess',
      active: true,
    });
    expect(replaced.status).toBe(200);
    expect((await context.internalAdapter.findUserById(betterAuthUser?.user.id ?? ''))?.name).toBe(
      'Countess',
    );

    const deleted = await send('DELETE', `/Users/${id}`);
    expect(deleted.status).toBe(204);
    expect((await send('GET', `/Users/${id}`)).status).toBe(404);
    expect(await rows('scim_user')).toEqual([]);
    expect(await rows('scim_identity_tombstone')).toHaveLength(1);
    expect(await rows('scim_request_guard')).toEqual([]);

    const recreated = await send('POST', '/Users', {
      schemas: [USER_SCHEMA],
      userName: 'ada@example.com',
      externalId: 'ext-ada',
    });
    expect(recreated.status).toBe(201);
    expect((await rows<{ user_id: string }>('scim_user'))[0]?.user_id).toBe(betterAuthUser?.user.id);
  });
});
