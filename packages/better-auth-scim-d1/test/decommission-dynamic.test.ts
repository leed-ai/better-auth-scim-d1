// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-dynamic-authentication.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { addCredential, createDynamicInstance } from './support/dynamic-credentials.ts';
import { persisted } from './support/persisted.ts';

describe('SCIM dynamic connection decommissioning', () => {
  it('rejects a resolved dynamic connection after terminal decommissioning', async () => {
    const instance = await createDynamicInstance();
    await addCredential({
      token: 'decommissioned-token',
      connectionId: 'dynamic-decommissioned-tenant',
      provisioningDomainId: 'decommissioned-workspace',
    });
    const created = await instance.createUser('decommissioned-token', {
      userName: 'decommissioned@example.com',
    });
    const decommissioned = await instance.api.decommissionSCIMConnection({
      body: { connectionId: 'dynamic-decommissioned-tenant' },
    });
    const rejected = await instance.listUsers('decommissioned-token');
    expect(created.response.status).toBe(201);
    expect(decommissioned).toMatchObject({ status: 'complete', reconciledUsers: 1, batches: 1 });
    expect(rejected.response.status).toBe(401);
    expect(rejected.response.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');
    expect(await persisted.scimConnections()).toEqual([
      expect.objectContaining({
        id: 'dynamic-decommissioned-tenant',
        provisioningDomainId: 'decommissioned-workspace',
        status: 'complete',
      }),
    ]);
  });

  it('permanently decommissions a dynamic connection before its first request', async () => {
    const instance = await createDynamicInstance();
    await addCredential({
      token: 'never-used-decommissioned-token',
      connectionId: 'never-used-decommissioned-tenant',
      provisioningDomainId: 'never-used-decommissioned-workspace',
    });
    const decommissioned = await instance.api.decommissionSCIMConnection({
      body: {
        connectionId: 'never-used-decommissioned-tenant',
        provisioningDomainId: 'never-used-decommissioned-workspace',
      },
    });
    const rejected = await instance.listUsers('never-used-decommissioned-token');
    expect(decommissioned).toEqual({
      connectionId: 'never-used-decommissioned-tenant',
      provisioningDomainId: 'never-used-decommissioned-workspace',
      status: 'complete',
      decommissionedAt: expect.any(Date),
      completedAt: expect.any(Date),
      retryAfter: null,
      reconciledUsers: 0,
      batches: 0,
    });
    expect(rejected.response.status).toBe(401);
    expect(rejected.response.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');
    expect(await persisted.scimConnections()).toEqual([
      expect.objectContaining({
        id: 'never-used-decommissioned-tenant',
        provisioningDomainId: 'never-used-decommissioned-workspace',
        status: 'complete',
        decommissionReconciledUserCount: 0,
        decommissionBatchCount: 0,
      }),
    ]);
  });

  it('keeps a never-used terminal binding idempotent and immutable', async () => {
    const instance = await createDynamicInstance();
    const body = {
      connectionId: 'idempotent-tombstone-tenant',
      provisioningDomainId: 'idempotent-tombstone-workspace',
    };
    const first = await instance.api.decommissionSCIMConnection({ body });
    const repeated = await instance.api.decommissionSCIMConnection({ body });
    const before = await persisted.scimConnections();
    await expect(
      instance.api.decommissionSCIMConnection({
        body: { connectionId: body.connectionId, provisioningDomainId: 'different-workspace' },
      }),
    ).rejects.toThrow('is already bound to provisioning domain');
    expect(repeated).toEqual(first);
    expect(await persisted.scimConnections()).toEqual(before);
    expect(before).toEqual([
      expect.objectContaining({
        id: body.connectionId,
        provisioningDomainId: body.provisioningDomainId,
        status: 'complete',
      }),
    ]);
  });

  it('preserves the missing-binding error for legacy decommission calls', async () => {
    const instance = await createDynamicInstance();
    await expect(
      instance.api.decommissionSCIMConnection({ body: { connectionId: 'legacy-never-used-tenant' } }),
    ).rejects.toThrow('SCIM connection "legacy-never-used-tenant" has no persisted binding.');
    expect(await persisted.scimConnections()).toEqual([]);
  });

  it('does not mutate an active binding when decommissioning names another domain', async () => {
    const instance = await createDynamicInstance();
    await addCredential({
      token: 'active-domain-mismatch-token',
      connectionId: 'active-domain-mismatch-tenant',
      provisioningDomainId: 'active-domain-mismatch-workspace',
    });
    const created = await instance.createUser('active-domain-mismatch-token', {
      userName: 'bound@example.com',
    });
    expect(created.response.status).toBe(201);
    const before = await persisted.scimConnections();
    await expect(
      instance.api.decommissionSCIMConnection({
        body: { connectionId: 'active-domain-mismatch-tenant', provisioningDomainId: 'different-workspace' },
      }),
    ).rejects.toThrow('is already bound to provisioning domain');
    expect(await persisted.scimConnections()).toEqual(before);
    expect((await instance.listUsers('active-domain-mismatch-token')).response.status).toBe(200);
  });

  it('converges authentication racing a never-used tombstone', async () => {
    let continueAuthentication: (() => void) | undefined;
    const authenticationMayContinue = new Promise<void>((resolve) => {
      continueAuthentication = resolve;
    });
    let markCredentialAccepted: (() => void) | undefined;
    const credentialAccepted = new Promise<void>((resolve) => {
      markCredentialAccepted = resolve;
    });
    const instance = await createDynamicInstance({
      async afterCredentialAccepted() {
        markCredentialAccepted?.();
        await authenticationMayContinue;
      },
    });
    await addCredential({
      token: 'tombstone-race-token',
      connectionId: 'tombstone-race-tenant',
      provisioningDomainId: 'tombstone-race-workspace',
    });
    const authenticating = instance.listUsers('tombstone-race-token');
    await credentialAccepted;
    const decommissioned = await instance.api.decommissionSCIMConnection({
      body: { connectionId: 'tombstone-race-tenant', provisioningDomainId: 'tombstone-race-workspace' },
    });
    continueAuthentication?.();
    const rejected = await authenticating;
    expect(decommissioned.status).toBe('complete');
    expect(rejected.response.status).toBe(401);
    expect(await persisted.scimConnections()).toEqual([
      expect.objectContaining({
        id: 'tombstone-race-tenant',
        provisioningDomainId: 'tombstone-race-workspace',
        status: 'complete',
      }),
    ]);
  });
});
