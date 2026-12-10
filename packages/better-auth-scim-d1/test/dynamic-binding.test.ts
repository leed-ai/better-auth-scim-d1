// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-dynamic-authentication.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { addCredential, createDynamicInstance, updateCredential } from './support/dynamic-credentials.ts';
import { persisted } from './support/persisted.ts';

describe('SCIM dynamic connection bindings', () => {
  it('applies dynamic credential revocation prospectively to real HTTP requests', async () => {
    let markCredentialAccepted: (() => void) | undefined;
    let releaseAcceptedRequest: (() => void) | undefined;
    const credentialAccepted = new Promise<void>((resolve) => {
      markCredentialAccepted = resolve;
    });
    const acceptedRequestMayContinue = new Promise<void>((resolve) => {
      releaseAcceptedRequest = resolve;
    });
    const instance = await createDynamicInstance({
      async afterCredentialAccepted() {
        markCredentialAccepted?.();
        await acceptedRequestMayContinue;
      },
    });
    const credential = await addCredential({
      token: 'prospective-revocation-token',
      connectionId: 'prospective-revocation-tenant',
      provisioningDomainId: 'prospective-revocation-workspace',
    });
    const acceptedRequest = instance.createUser('prospective-revocation-token', {
      userName: 'accepted-before-revocation@example.com',
    });
    await credentialAccepted;
    await updateCredential(credential.id, 'status', 'revoked');
    releaseAcceptedRequest?.();
    const acceptedResult = await acceptedRequest;
    const laterResult = await instance.listUsers('prospective-revocation-token');

    expect(acceptedResult.response.status).toBe(201);
    expect(laterResult.response.status).toBe(401);
    expect(laterResult.response.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');
    expect(await persisted.scimConnections()).toEqual([
      expect.objectContaining({
        id: 'prospective-revocation-tenant',
        provisioningDomainId: 'prospective-revocation-workspace',
      }),
    ]);
    expect(await persisted.scimUsers()).toEqual([
      expect.objectContaining({ userName: 'accepted-before-revocation@example.com' }),
    ]);
  });

  // The binding is written by a connection's first write, inside that write's batch; a read
  // creates none. So the first use here is a create, where upstream bound on a first list.
  it('preserves the first dynamic connection-to-domain binding on remap attempts', async () => {
    const instance = await createDynamicInstance();
    const credential = await addCredential({
      token: 'remap-token',
      connectionId: 'dynamic-remap-tenant',
      provisioningDomainId: 'original-workspace',
    });
    const readBeforeBinding = await instance.listUsers('remap-token');
    expect(await persisted.scimConnections()).toEqual([]);
    const first = await instance.createUser('remap-token', { userName: 'remap@example.com' });
    await updateCredential(credential.id, 'provisioning_domain_id', 'different-workspace');
    const remapped = await instance.listUsers('remap-token');
    const remappedWrite = await instance.createUser('remap-token', { userName: 'remapped@example.com' });

    expect(readBeforeBinding.response.status).toBe(200);
    expect(first.response.status).toBe(201);
    expect(remapped.response.status).toBe(409);
    expect(remappedWrite.response.status).toBe(409);
    expect(await persisted.scimConnections()).toEqual([
      expect.objectContaining({
        id: 'dynamic-remap-tenant',
        provisioningDomainId: 'original-workspace',
        status: 'active',
      }),
    ]);
    expect(await persisted.scimUsers()).toHaveLength(1);
  });

  // Upstream raced two first reads; here the binding comes with the first write, so two first
  // writes race to insert it, and both commit against the one row.
  it('converges parallel first use on one dynamic binding', async () => {
    const instance = await createDynamicInstance();
    await addCredential({
      token: 'parallel-token',
      connectionId: 'dynamic-parallel-tenant',
      provisioningDomainId: 'parallel-workspace',
    });
    const responses = await Promise.all([
      instance.createUser('parallel-token', { userName: 'first-parallel@example.com' }),
      instance.createUser('parallel-token', { userName: 'second-parallel@example.com' }),
      instance.listUsers('parallel-token'),
    ]);
    expect(responses.map(({ response }) => response.status)).toEqual([201, 201, 200]);
    expect(await persisted.scimConnections()).toEqual([
      expect.objectContaining({ id: 'dynamic-parallel-tenant', provisioningDomainId: 'parallel-workspace' }),
    ]);
    expect(await persisted.scimUsers()).toHaveLength(2);
    expect(await persisted.guards()).toEqual([]);
  });
});
