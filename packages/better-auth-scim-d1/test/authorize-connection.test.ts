// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMConnectionAuthorization, SCIMConnectionAuthorizationInput } from '../src/configuration.ts';
import { createTestAuth, rows, scimHeaders } from './support/auth.ts';
import { CONNECTION_A, USER_SCHEMA } from './support/identity.ts';

const TOKEN = 'connection-a-token';
const allow = (): SCIMConnectionAuthorization => undefined;

/** An instance whose authorizeConnection answers what `decide` says, recording every call. */
async function createAuthorizingInstance() {
  const calls: SCIMConnectionAuthorizationInput[] = [];
  const projected: string[] = [];
  let decide = allow;
  const instance = await createTestAuth({
    connections: [CONNECTION_A],
    authorizeConnection(input) {
      calls.push(input);
      return decide();
    },
    projection: {
      reconcileUser(state) {
        projected.push(state.userId);
      },
    },
  });
  const send = async (path: string, method = 'GET', body?: unknown) =>
    await instance.request(`/scim/v2${path}`, {
      method,
      headers: scimHeaders(TOKEN),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const setDecision = (next: () => SCIMConnectionAuthorization) => {
    decide = next;
  };
  return { ...instance, calls, projected, send, setDecision };
}

const user = (userName: string) => ({ schemas: [USER_SCHEMA], userName });

describe('authorizeConnection', () => {
  it('receives the verified connection, principal and request, and lets an allowed request through', async () => {
    const { send, calls, setDecision } = await createAuthorizingInstance();
    setDecision(() => ({ action: 'allow' }));
    expect((await send('/Users', 'POST', user('ada@example.com'))).status).toBe(201);
    expect(calls).toEqual([
      {
        connection: { id: 'workforce-a', provisioningDomainId: 'workforce-a' },
        principal: expect.objectContaining({
          type: 'static-bearer',
          connectionId: 'workforce-a',
          credentialId: 'connection-a-token',
        }),
        request: { method: 'POST', path: '/scim/v2/Users', headers: expect.any(Headers) },
      },
    ]);
    expect((await send('/Users')).status).toBe(200);
  });

  it('answers a rejection as a SCIM error on reads and writes and writes nothing', async () => {
    const { send, setDecision } = await createAuthorizingInstance();
    setDecision(() => ({ action: 'reject', detail: 'SCIM is not available for this tenant' }));
    const refused = await send('/Users', 'POST', user('grace@example.com'));
    expect(refused.status).toBe(403);
    expect(refused.headers.get('content-type')).toBe('application/scim+json');
    expect(await refused.json()).toMatchObject({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
      status: '403',
      detail: 'SCIM is not available for this tenant',
    });
    expect((await send('/Groups')).status).toBe(403);
    expect(await rows('scim_user')).toEqual([]);
    expect(await rows('user')).toEqual([]);
    expect(await rows('scim_connection')).toEqual([]);
    setDecision(() => ({ action: 'reject', status: 409, detail: 'Busy', scimType: 'uniqueness' }));
    expect(await (await send('/Users')).json()).toMatchObject({ status: '409', scimType: 'uniqueness' });
  });

  it('refuses Group writes and both resource searches, which it sees as the GET they are rewritten to', async () => {
    const { send, calls, setDecision } = await createAuthorizingInstance();
    setDecision(() => ({ action: 'reject', detail: 'Suspended' }));
    const group = { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], displayName: 'Admins' };
    expect((await send('/Groups', 'POST', group)).status).toBe(403);
    const search = { schemas: ['urn:ietf:params:scim:api:messages:2.0:SearchRequest'] };
    expect((await send('/Users/.search', 'POST', search)).status).toBe(403);
    expect((await send('/Groups/.search', 'POST', search)).status).toBe(403);
    expect(calls.map(({ request }) => `${request.method} ${request.path}`)).toEqual([
      'POST /scim/v2/Groups',
      'GET /scim/v2/Users',
      'GET /scim/v2/Groups',
    ]);
    expect(await rows('scim_group')).toEqual([]);
  });

  it('answers a SCIM 500 when the hook throws', async () => {
    const { send, setDecision } = await createAuthorizingInstance();
    setDecision(() => {
      throw new Error('entitlements unavailable');
    });
    const response = await send('/Users');
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ detail: 'SCIM connection authorization failed' });
  });

  it('does not process pending projection work for a refused connection', async () => {
    const { send, setDecision, projected, database } = await createAuthorizingInstance();
    expect((await send('/Users', 'POST', user('linus@example.com'))).status).toBe(201);
    const [created] = await rows<{ user_id: string }>('scim_user');
    await database
      .prepare(
        'INSERT INTO scim_projection_pending (provisioning_domain_id, user_id, created_at) VALUES (?, ?, ?)',
      )
      .bind('workforce-a', created?.user_id, new Date().toISOString())
      .run();
    const before = projected.length;
    setDecision(() => ({ action: 'reject', detail: 'Suspended' }));
    expect((await send('/Users')).status).toBe(403);
    expect(projected).toHaveLength(before);
    expect(await rows('scim_projection_pending')).toHaveLength(1);
    setDecision(allow);
    expect((await send('/Users')).status).toBe(200);
    expect(projected).toHaveLength(before + 1);
    expect(await rows('scim_projection_pending')).toEqual([]);
  });

  it('does not run for the unauthenticated discovery endpoints', async () => {
    const { send, calls } = await createAuthorizingInstance();
    expect((await send('/ServiceProviderConfig')).status).toBe(200);
    expect(calls).toEqual([]);
  });
});
