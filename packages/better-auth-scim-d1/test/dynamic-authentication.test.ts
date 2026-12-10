// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-dynamic-authentication.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMBearerTokenVerification } from '../src/configuration.ts';
import { rows, scimHeaders } from './support/auth.ts';
import { CONTRACT_PATCH_SCHEMA } from './support/contract-http.ts';
import {
  addCredential,
  createDynamicInstance,
  type DynamicCredential,
} from './support/dynamic-credentials.ts';
import { persisted } from './support/persisted.ts';

/** A verifier result built from plain data, so malformed shapes reach the plugin as a verifier could return them. */
function verification(value: unknown): SCIMBearerTokenVerification {
  return JSON.parse(JSON.stringify(value));
}

describe('SCIM dynamic connection authentication', () => {
  it('resolves application-owned credentials and isolates equal external IDs over HTTP', async () => {
    const instance = await createDynamicInstance();
    await addCredential({
      token: 'tenant-a-token',
      connectionId: 'dynamic-tenant-a',
      provisioningDomainId: 'workspace-a',
    });
    await addCredential({
      token: 'tenant-b-token',
      connectionId: 'dynamic-tenant-b',
      provisioningDomainId: 'workspace-b',
    });

    const tenantA = await instance.createUser('tenant-a-token', {
      userName: 'employee-a@example.com',
      externalId: 'shared-directory-user',
    });
    const tenantB = await instance.createUser('tenant-b-token', {
      userName: 'employee-b@example.com',
      externalId: 'shared-directory-user',
    });
    const tenantAUsers = await instance.listUsers('tenant-a-token');
    const tenantBUsers = await instance.listUsers('tenant-b-token');
    const crossTenantPatch = await instance.fetch(`${instance.usersURL}/${String(tenantB.body['id'])}`, {
      method: 'PATCH',
      headers: scimHeaders('tenant-a-token'),
      body: JSON.stringify({
        schemas: [CONTRACT_PATCH_SCHEMA],
        Operations: [{ op: 'replace', path: 'active', value: false }],
      }),
    });
    const tenantBResource = await instance.fetch(`${instance.usersURL}/${String(tenantB.body['id'])}`, {
      headers: scimHeaders('tenant-b-token'),
    });

    expect(tenantA.response.status).toBe(201);
    expect(tenantB.response.status).toBe(201);
    expect(crossTenantPatch.status).toBe(404);
    expect(tenantBResource.status).toBe(200);
    expect((await tenantBResource.json<{ active: boolean }>()).active).toBe(true);
    expect(tenantAUsers.body).toMatchObject({
      totalResults: 1,
      Resources: [{ id: tenantA.body['id'], externalId: 'shared-directory-user' }],
    });
    expect(tenantBUsers.body).toMatchObject({
      totalResults: 1,
      Resources: [{ id: tenantB.body['id'], externalId: 'shared-directory-user' }],
    });

    const bindings = await persisted.scimConnections();
    const scimUsers = await persisted.scimUsers();
    const subjects = await persisted.scimSubjects();
    expect(bindings).toHaveLength(2);
    expect(bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'dynamic-tenant-a', provisioningDomainId: 'workspace-a' }),
        expect.objectContaining({ id: 'dynamic-tenant-b', provisioningDomainId: 'workspace-b' }),
      ]),
    );
    expect(scimUsers).toHaveLength(2);
    expect(scimUsers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ connectionId: 'dynamic-tenant-a', provisioningDomainId: 'workspace-a' }),
        expect.objectContaining({ connectionId: 'dynamic-tenant-b', provisioningDomainId: 'workspace-b' }),
      ]),
    );
    expect(new Set(scimUsers.map(({ userId }) => userId)).size).toBe(2);
    expect(subjects).toHaveLength(2);
    expect(subjects.map((subject) => subject['profileSourceId'])).toEqual(
      expect.arrayContaining(scimUsers.map(({ id }) => id)),
    );
    expect(await rows('account')).toEqual([]);
    const credentials = await rows<DynamicCredential>('test_scim_credential');
    expect(credentials).toHaveLength(2);
    expect(credentials.every((credential) => credential.last_authenticated_at)).toBe(true);
  });

  it('rejects unknown, malformed, ambiguous, and static-colliding resolutions before writes', async () => {
    const validFields = { credentialId: 'dynamic-credential', scopes: ['scim.users.read'] };
    const dynamic = { id: 'dynamic-tenant', provisioningDomainId: 'workspace' };
    const overrides = new Map<string, SCIMBearerTokenVerification>([
      [
        'malformed-token',
        verification({ connection: { ...dynamic, id: ' dynamic-tenant ' }, ...validFields }),
      ],
      [
        'ambiguous-token',
        verification({ connectionId: 'configured-tenant', connection: dynamic, ...validFields }),
      ],
      ['missing-domain-token', verification({ connection: { id: 'dynamic-tenant' }, ...validFields })],
      [
        'invalid-credential-token',
        verification({
          connection: dynamic,
          credentialId: ' invalid-credential ',
          scopes: ['scim.users.read'],
        }),
      ],
      [
        'empty-scopes-token',
        verification({ connection: dynamic, credentialId: 'dynamic-credential', scopes: [] }),
      ],
      ['invalid-expiry-token', verification({ connection: dynamic, ...validFields, expiresAt: 'tomorrow' })],
      [
        'expired-result-token',
        {
          connection: dynamic,
          credentialId: 'dynamic-credential',
          scopes: ['scim.users.read'],
          expiresAt: new Date(Date.now() - 60_000),
        },
      ],
      [
        'unknown-configured-token',
        verification({ connectionId: 'missing-configured-tenant', ...validFields }),
      ],
      ['missing-connection-token', verification(validFields)],
      [
        'colliding-token',
        verification({
          connection: { id: 'configured-tenant', provisioningDomainId: 'dynamic-workspace' },
          ...validFields,
        }),
      ],
    ]);
    const instance = await createDynamicInstance({
      connections: [{ id: 'configured-tenant', credentials: [] }],
      overrides,
    });
    for (const token of ['unknown-token', ...overrides.keys()]) {
      const result = await instance.listUsers(token);
      expect([token, result.response.status, result.response.headers.get('www-authenticate')]).toEqual([
        token,
        401,
        'Bearer realm="SCIM"',
      ]);
    }
    expect(await persisted.scimConnections()).toEqual([]);
    expect(await persisted.scimUsers()).toEqual([]);
    expect(await persisted.users()).toEqual([]);
  });

  it('checks dynamic credential scopes and expiry before binding or provisioning', async () => {
    const instance = await createDynamicInstance();
    await addCredential({
      token: 'read-only-token',
      connectionId: 'read-only-tenant',
      provisioningDomainId: 'read-only-workspace',
      scopes: ['scim.users.read'],
    });
    const expiredCredential = await addCredential({
      token: 'expired-token',
      connectionId: 'expired-tenant',
      provisioningDomainId: 'expired-workspace',
      expiresAt: new Date(Date.now() - 60_000),
    });
    const insufficientScope = await instance.createUser('read-only-token', {
      userName: 'read-only@example.com',
    });
    const expired = await instance.createUser('expired-token', { userName: 'expired@example.com' });
    expect(insufficientScope.response.status).toBe(403);
    expect(expired.response.status).toBe(401);
    expect(expired.response.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');
    expect(await persisted.scimConnections()).toEqual([]);
    expect(await persisted.scimUsers()).toEqual([]);
    expect(await persisted.users()).toEqual([]);
    const stored = (await rows<DynamicCredential>('test_scim_credential')).find(
      ({ id }) => id === expiredCredential.id,
    );
    expect(stored?.last_authenticated_at ?? null).toBeNull();
  });
});
