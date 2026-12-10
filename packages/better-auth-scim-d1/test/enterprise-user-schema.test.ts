// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-enterprise-user.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, expectTypeOf, it } from 'vite-plus/test';

import type {
  SCIMCanonicalManager,
  SCIMCanonicalUser,
  SCIMEnterpriseUser,
} from '../src/user-resource-types.ts';
import { createEnterpriseFixture, createWorkforceUser, storedAttributesText } from './support/enterprise.ts';
import { SCIM_PATCH_SCHEMA, SCIM_USER_SCHEMA } from './support/scim-http.ts';

const SCIM_MICROSOFT_GRAPH_USER_SCHEMA = 'urn:ietf:params:scim:schemas:extension:Microsoft:Entra:2.0:User';
const SCIM_MICROSOFT_ENTRA_LEGACY_GROUP_SCHEMA =
  'http://schemas.microsoft.com/2006/11/ResourceManagement/ADSCIM/2.0/Group';

describe('SCIM Enterprise User PATCH message and primaries', () => {
  it('requires exactly the PatchOp schema on User PATCH without mutating rejected resources', async () => {
    const fixture = await createEnterpriseFixture();
    const created = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'patch-message-schema@example.com',
      title: 'Original title',
    });
    const beforeRejectedPatches = await storedAttributesText(created.id);

    for (const unsupportedSchema of [
      SCIM_MICROSOFT_GRAPH_USER_SCHEMA,
      SCIM_MICROSOFT_ENTRA_LEGACY_GROUP_SCHEMA,
    ]) {
      const response = await fixture.send(`/scim/v2/Users/${encodeURIComponent(created.id)}`, {
        method: 'PATCH',
        token: 'workforce-token',
        body: {
          schemas: [SCIM_PATCH_SCHEMA, unsupportedSchema],
          Operations: [{ op: 'Replace', path: 'title', value: 'Must not persist' }],
        },
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ scimType: 'invalidValue' });
      expect(await storedAttributesText(created.id)).toBe(beforeRejectedPatches);
    }

    const acceptedResponse = await fixture.send(
      `/scim/v2/Users/${encodeURIComponent(created.id)}?attributes=title`,
      {
        method: 'PATCH',
        token: 'workforce-token',
        body: {
          schemas: [SCIM_PATCH_SCHEMA],
          Operations: [{ op: 'Replace', path: 'title', value: 'Accepted title' }],
        },
      },
    );
    expect(acceptedResponse.status).toBe(200);
    expect(await acceptedResponse.json()).toMatchObject({
      schemas: [SCIM_USER_SCHEMA],
      id: created.id,
      title: 'Accepted title',
    });
    expect(JSON.parse(await storedAttributesText(created.id))).toMatchObject({ title: 'Accepted title' });
  });

  it('demotes existing primary values for every structured core attribute over HTTP', async () => {
    const fixture = await createEnterpriseFixture();
    const created = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'primary-values@example.com',
      phoneNumbers: [{ value: '+1-555-0100', type: 'work', primary: true }],
      addresses: [{ locality: 'Seattle', type: 'work', primary: true }],
      roles: [{ value: 'analyst', type: 'work', primary: true }],
      entitlements: [{ value: 'standard', type: 'work', primary: true }],
    });

    const patchResponse = await fixture.send(
      `/scim/v2/Users/${encodeURIComponent(created.id)}?attributes=phoneNumbers,addresses,roles,entitlements`,
      {
        method: 'PATCH',
        token: 'workforce-token',
        body: {
          schemas: [SCIM_PATCH_SCHEMA],
          Operations: [
            {
              op: 'Add',
              value: {
                phoneNumbers: [{ value: '+1-555-0199', type: 'mobile', primary: true }],
                addresses: [{ locality: 'Vancouver', type: 'home', primary: true }],
                roles: [{ value: 'manager', type: 'project', primary: true }],
                entitlements: [{ value: 'premium', type: 'license', primary: true }],
              },
            },
          ],
        },
      },
    );
    expect(patchResponse.status).toBe(200);
    expect(await patchResponse.json()).toMatchObject({
      phoneNumbers: [
        { value: '+1-555-0100', type: 'work', primary: false },
        { value: '+1-555-0199', type: 'mobile', primary: true },
      ],
      addresses: [
        { locality: 'Seattle', type: 'work', primary: false },
        { locality: 'Vancouver', type: 'home', primary: true },
      ],
      roles: [
        { value: 'analyst', type: 'work', primary: false },
        { value: 'manager', type: 'project', primary: true },
      ],
      entitlements: [
        { value: 'standard', type: 'work', primary: false },
        { value: 'premium', type: 'license', primary: true },
      ],
    });
  });

  it('exposes typed Enterprise User and manager callback data', () => {
    expectTypeOf<{ value: string }>().toMatchTypeOf<SCIMCanonicalManager>();
    expectTypeOf<{ $ref: string }>().toMatchTypeOf<SCIMCanonicalManager>();
    expectTypeOf<SCIMCanonicalManager>().not.toHaveProperty('displayName');
    expectTypeOf<SCIMEnterpriseUser>().toMatchTypeOf<{
      employeeNumber?: string;
      costCenter?: string;
      organization?: string;
      division?: string;
      department?: string;
      manager?: SCIMCanonicalManager;
    }>();
    expectTypeOf<SCIMCanonicalUser['enterprise']>().toEqualTypeOf<SCIMEnterpriseUser | undefined>();
  });
});
