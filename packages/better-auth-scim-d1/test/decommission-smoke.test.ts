// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import { ALL_SCOPES, createTestAuth, HASH_SECRET, rows, scimHeaders } from './support/auth.ts';

describe('decommissioning', () => {
  it('retires a managed connection, reconciling its users without it', async () => {
    const reconciled: unknown[] = [];
    const instance = await createTestAuth({
      managedConnections: { credentialHashSecret: HASH_SECRET },
      identity: { reconcileUser: (state) => void reconciled.push(state) },
    });
    const created = await instance.api.createSCIMManagedConnection({
      body: {
        creationRequestId: 'decommission-smoke-request',
        provisioningDomainId: 'acme',
        actorId: 'admin',
        scopes: ALL_SCOPES,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const response = await instance.request('/scim/v2/Users', {
      method: 'POST',
      headers: scimHeaders(created.token),
      body: JSON.stringify({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        userName: 'ada@example.com',
      }),
    });
    expect(response.status).toBe(201);
    const session = await instance.context.internalAdapter.createSession(
      (await rows<{ user_id: string }>('scim_user'))[0]?.user_id ?? '',
    );
    expect(session).toBeTruthy();
    const result = await instance.api.decommissionSCIMManagedConnection({
      body: { connectionId: created.connection.connectionId, provisioningDomainId: 'acme', actorId: 'admin' },
    });
    expect(result.connection.status).toBe('decommissioned');
    expect(result.decommission).toMatchObject({ status: 'complete', reconciledUsers: 1, batches: 1 });
    expect(reconciled.at(-1)).toMatchObject({ active: false, sources: [] });
    expect(await rows('session')).toEqual([]);
    const after = await instance.request('/scim/v2/Users', { headers: scimHeaders(created.token) });
    expect(after.status).toBe(401);
    expect(await rows('scim_request_guard')).toEqual([]);
  });
});
