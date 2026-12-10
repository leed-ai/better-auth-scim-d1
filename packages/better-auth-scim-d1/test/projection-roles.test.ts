// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-projection.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, expectTypeOf, it } from 'vite-plus/test';

import type { SCIMAuthorizationSource, SCIMProjectedRoleGrant, SCIMProjection } from '../src/scim-d1.ts';
import { createTestAuth } from './support/auth.ts';
import { persisted } from './support/persisted.ts';
import {
  bearer,
  connection,
  DOMAIN,
  GROUP_SCHEMA,
  PATCH_SCHEMA,
  recordProjections,
  USER_SCHEMA,
} from './support/projection.ts';

const TOKEN = 'test-scim-token';

it('exposes source-aware projection contracts without persistence details', () => {
  type RoleMapping = NonNullable<SCIMProjection['roles']>['map'];
  type Source = Parameters<RoleMapping>[0]['source'];
  expectTypeOf<Source>().toEqualTypeOf<SCIMAuthorizationSource>();
  expectTypeOf<Source['type']>().toEqualTypeOf<'group'>();
  expectTypeOf<SCIMProjectedRoleGrant['source']>().toEqualTypeOf<Source>();
});

describe('SCIM role projection', () => {
  it('projects an allowlisted custom role with source-aware provenance', async () => {
    const projections = recordProjections();
    let mappedRoles: string[] = ['billing-manager', 'missing-role'];
    const { api } = await createTestAuth({
      connections: [connection('workforce', TOKEN)],
      projection: {
        roles: {
          map: ({ source }) => (source.externalId === 'finance-admins' ? mappedRoles : []),
          exists: ({ role }) => role === 'billing-manager',
        },
        reconcileUser: projections.reconcileUser,
      },
    });
    const createdUser = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com' },
      headers: bearer(TOKEN),
    });
    const [userLink] = await persisted.scimUsers();
    if (!userLink) throw new Error('Expected a SCIM User link');
    const createdGroup = await api.createSCIMGroup({
      body: {
        schemas: [GROUP_SCHEMA],
        externalId: 'finance-admins',
        displayName: 'Finance administrators',
        members: [{ value: createdUser.id }],
      },
      headers: bearer(TOKEN),
    });

    expect(await persisted.scimGrants()).toEqual([
      expect.objectContaining({
        connectionId: 'workforce',
        provisioningDomainId: DOMAIN,
        scimUserId: createdUser.id,
        userId: userLink.userId,
        sourceKind: 'group',
        sourceId: createdGroup.id,
        sourceValue: 'finance-admins',
        role: 'billing-manager',
      }),
    ]);
    expect(projections.states.at(-1)).toMatchObject({
      provisioningDomainId: DOMAIN,
      userId: userLink.userId,
      active: true,
      sources: [
        { id: createdUser.id, connectionId: 'workforce', provisioningDomainId: DOMAIN, active: true },
      ],
      grants: [
        {
          source: {
            type: 'group',
            id: createdGroup.id,
            externalId: 'finance-admins',
            displayName: 'Finance administrators',
          },
          role: 'billing-manager',
        },
      ],
    });
    expect(await persisted.users()).toHaveLength(1);

    mappedRoles = [];
    expect(await api.reconcileSCIMProjection({ body: { provisioningDomainId: DOMAIN } })).toEqual({
      provisioningDomainId: DOMAIN,
      reconciledUsers: 1,
      batches: 1,
    });
    expect(await persisted.scimGrants()).toEqual([]);
    expect(projections.states.at(-1)).toMatchObject({ userId: userLink.userId, active: true, grants: [] });

    mappedRoles = JSON.parse('[42]');
    await expect(api.reconcileSCIMProjection({ body: { provisioningDomainId: DOMAIN } })).rejects.toThrow(
      'SCIM role mapping failed',
    );
  });

  it('reconciles complete User lifecycle state without Groups', async () => {
    const projections = recordProjections();
    const { api } = await createTestAuth({
      connections: [connection('workforce', TOKEN)],
      projection: { reconcileUser: projections.reconcileUser },
    });
    const createdUser = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'grace@example.com', active: true },
      headers: bearer(TOKEN),
    });
    const [userLink] = await persisted.scimUsers();
    await api.patchSCIMUser({
      params: { userId: createdUser.id },
      body: { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: false }] },
      headers: bearer(TOKEN),
    });
    await api.deleteSCIMUser({ params: { userId: createdUser.id }, headers: bearer(TOKEN) });

    expect(projections.states.map(({ active, grants }) => ({ active, grants }))).toEqual([
      { active: true, grants: [] },
      { active: false, grants: [] },
      { active: false, grants: [] },
    ]);
    expect((await persisted.users()).map((user) => user['id'])).toEqual([userLink?.userId]);
  });

  it('rolls back User creation when the application projection fails', async () => {
    const { api } = await createTestAuth({
      connections: [connection('workforce', TOKEN)],
      projection: {
        reconcileUser: () => {
          throw new Error('Application projection failed');
        },
      },
    });
    await expect(
      api.createSCIMUser({
        body: { schemas: [USER_SCHEMA], userName: 'rollback@example.com' },
        headers: bearer(TOKEN),
      }),
    ).rejects.toThrow('SCIM projection reconciliation failed');
    expect(await persisted.users()).toEqual([]);
    expect(await persisted.scimSubjects()).toEqual([]);
    expect(await persisted.scimUsers()).toEqual([]);
    expect(await persisted.scimGrants()).toEqual([]);
    expect(await persisted.scimConnections()).toEqual([]);
    expect(await persisted.guards()).toEqual([]);
  });
});
