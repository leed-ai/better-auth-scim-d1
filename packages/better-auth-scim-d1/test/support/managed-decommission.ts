// SPDX-License-Identifier: MIT
import type { SCIMIdentity, SCIMProjection } from '../../src/hook-types.ts';
import { ALL_SCOPES, createTestAuth, HASH_SECRET, scimHeaders } from './auth.ts';

const DAY = 24 * 60 * 60 * 1_000;
let sequence = 0;

/** A managed catalog with optional hooks, one managed connection in `organization-acme`, and HTTP helpers. */
export async function createManagedDecommissionFixture(
  hooks: { projection?: SCIMProjection; identity?: SCIMIdentity } = {},
) {
  const instance = await createTestAuth({
    managedConnections: { credentialHashSecret: HASH_SECRET },
    ...hooks,
  });
  sequence += 1;
  const created = await instance.api.createSCIMManagedConnection({
    body: {
      creationRequestId: `managed-decommission-request-${sequence}`,
      provisioningDomainId: 'organization-acme',
      actorId: 'admin-acme',
      scopes: ALL_SCOPES,
      expiresAt: new Date(Date.now() + DAY),
    },
  });
  const connection = {
    connectionId: created.connection.connectionId,
    provisioningDomainId: 'organization-acme',
  };
  const createUser = async (userName: string) => {
    const response = await instance.request('/scim/v2/Users', {
      method: 'POST',
      headers: scimHeaders(created.token),
      body: JSON.stringify({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName }),
    });
    return { status: response.status, body: await response.json<{ id: string }>() };
  };
  const listUsers = async () =>
    await instance.request('/scim/v2/Users', { headers: scimHeaders(created.token) });
  const decommission = async () =>
    await instance.api.decommissionSCIMManagedConnection({ body: { ...connection, actorId: 'admin-acme' } });
  return { ...instance, created, connection, createUser, listUsers, decommission };
}
