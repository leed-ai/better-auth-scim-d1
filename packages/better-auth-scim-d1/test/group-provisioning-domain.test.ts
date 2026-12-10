// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-provisioning-domain.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth } from './support/auth.ts';
import { authorization, createAuthOnSameDatabase, USER_SCHEMA } from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const headers = authorization('test-scim-token');
const connection = (provisioningDomainId: string) => ({
  id: 'workforce',
  provisioningDomainId,
  credentials: [{ type: 'bearer', id: 'test-scim-token', token: 'test-scim-token' }] as const,
});

describe('SCIM provisioning domain immutability for Groups', () => {
  it('rejects configuration drift instead of moving a persisted Group', async () => {
    const original = await createTestAuth({ connections: [connection('workspace-original')] });
    const group = await original.api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering' },
      headers,
    });
    const drifted = createAuthOnSameDatabase({ connections: [connection('workspace-drifted')] });
    await expect(drifted.api.getSCIMGroup({ params: { groupId: group.id }, headers })).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(drifted.api.listSCIMGroups({ headers })).rejects.toMatchObject({ statusCode: 409 });
    expect((await persisted.scimGroups())[0]?.['provisioningDomainId']).toBe('workspace-original');
  });

  it.each([
    ['Group', 'User'],
    ['User', 'Group'],
    ['Group', 'Group'],
  ] as const)(
    'rejects domain drift after provisioning only a %s before creating a %s',
    async (originalResource, driftedResource) => {
      const original = await createTestAuth({ connections: [connection('workspace-original')] });
      if (originalResource === 'Group') {
        await original.api.createSCIMGroup({
          body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering' },
          headers,
        });
      } else {
        await original.api.createSCIMUser({
          body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
          headers,
        });
      }
      const drifted = createAuthOnSameDatabase({ connections: [connection('workspace-drifted')] });
      const creation =
        driftedResource === 'User'
          ? drifted.api.createSCIMUser({
              body: { schemas: [USER_SCHEMA], userName: 'grace@example.com' },
              headers,
            })
          : drifted.api.createSCIMGroup({
              body: { schemas: [GROUP_SCHEMA], displayName: 'Finance' },
              headers,
            });
      await expect(creation).rejects.toMatchObject({ statusCode: 409 });
      expect(await persisted.scimConnections()).toEqual([
        expect.objectContaining({ id: 'workforce', provisioningDomainId: 'workspace-original' }),
      ]);
      expect(await persisted.scimUsers()).toHaveLength(originalResource === 'User' ? 1 : 0);
      expect(await persisted.scimGroups()).toHaveLength(originalResource === 'Group' ? 1 : 0);
    },
  );
});
