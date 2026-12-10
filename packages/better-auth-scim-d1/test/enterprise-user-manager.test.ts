// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-enterprise-user.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { BASE_URL } from './support/auth.ts';
import {
  createEnterpriseFixture,
  createWorkforceUser,
  type EnterpriseFixture,
  type SCIMUserResponse,
  storedAttributes,
  storedAttributesText,
} from './support/enterprise.ts';
import {
  SCIM_ENTERPRISE_USER_SCHEMA as ENTERPRISE,
  SCIM_PATCH_SCHEMA,
  SCIM_USER_SCHEMA,
} from './support/scim-http.ts';

async function patchUser(fixture: EnterpriseFixture, path: string, operations: unknown[]) {
  const response = await fixture.send(path, {
    method: 'PATCH',
    token: 'workforce-token',
    body: { schemas: [SCIM_PATCH_SCHEMA], Operations: operations },
  });
  const body = await response.json<SCIMUserResponse>();
  expect({ status: response.status, body: body }).toMatchObject({ status: 200 });
  return body;
}

async function getUser(fixture: EnterpriseFixture, id: string): Promise<SCIMUserResponse> {
  const response = await fixture.send(`/scim/v2/Users/${encodeURIComponent(id)}`, {
    token: 'workforce-token',
  });
  return await response.json<SCIMUserResponse>();
}

describe('SCIM Enterprise User manager', () => {
  it('accepts an RFC manager reference while discarding client readOnly displayName data', async () => {
    const fixture = await createEnterpriseFixture();
    const managerRef = `${BASE_URL}/api/auth/scim/v2/Users/manager`;
    const created = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      userName: 'reference-only-manager@example.com',
      [ENTERPRISE]: { manager: { $ref: managerRef, displayName: 'Client supplied display value' } },
    });
    expect(created[ENTERPRISE]?.manager).toEqual({ $ref: managerRef });
    expect(fixture.resolvedUsers[0]?.enterprise?.manager).toEqual({ $ref: managerRef });
    expect(await storedAttributes(created.id)).toMatchObject({
      enterprise: { manager: { $ref: managerRef } },
    });
    expect(await storedAttributesText(created.id)).not.toContain('displayName');
  });

  it('cascades an emptied manager object out of the Enterprise extension on subattribute removal', async () => {
    const fixture = await createEnterpriseFixture();
    const user = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      userName: 'manager-value-remove@example.com',
      [ENTERPRISE]: { manager: 'manager-id' },
    });
    const patched = await patchUser(
      fixture,
      `/scim/v2/Users/${encodeURIComponent(user.id)}?attributes=userName`,
      [{ op: 'Remove', path: `${ENTERPRISE}:manager.value` }],
    );
    expect(patched.schemas).toEqual([SCIM_USER_SCHEMA]);
    expect(patched).not.toHaveProperty(ENTERPRISE);
    expect(await getUser(fixture, user.id)).not.toHaveProperty(ENTERPRISE);
    expect(await storedAttributes(user.id)).not.toHaveProperty('enterprise');
  });

  it("clears manager on Microsoft Entra's replace-with-empty-string PATCH", async () => {
    const fixture = await createEnterpriseFixture();
    const user = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      userName: 'manager-empty-string-remove@example.com',
      [ENTERPRISE]: { manager: 'manager-id' },
    });
    const patched = await patchUser(fixture, `/scim/v2/Users/${encodeURIComponent(user.id)}`, [
      { op: 'replace', path: `${ENTERPRISE}:manager`, value: '' },
    ]);
    expect(patched.schemas).toEqual([SCIM_USER_SCHEMA]);
    expect(patched).not.toHaveProperty(ENTERPRISE);
    const fetched = await getUser(fixture, user.id);
    expect(fetched.schemas).toEqual([SCIM_USER_SCHEMA]);
    expect(fetched).not.toHaveProperty(ENTERPRISE);
  });

  it('resolves a bare Enterprise User sub-attribute name in the attributes projection', async () => {
    const fixture = await createEnterpriseFixture();
    const user = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      userName: 'bare-attribute-projection@example.com',
      roles: [{ value: 'engineer', primary: true }],
      [ENTERPRISE]: { manager: 'manager-id' },
    });
    const projected = await fixture.send(
      `/scim/v2/Users/${encodeURIComponent(user.id)}?attributes=${encodeURIComponent('userName,roles,manager')}`,
      { token: 'workforce-token' },
    );
    expect(await projected.json()).toEqual({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      id: user.id,
      userName: 'bare-attribute-projection@example.com',
      roles: [{ value: 'engineer', primary: true }],
      [ENTERPRISE]: { manager: { value: 'manager-id' } },
    });
  });

  it('applies a pathless Enterprise User root object with canonical persistence and response', async () => {
    const fixture = await createEnterpriseFixture();
    const manager = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'pathless-manager@example.com',
      displayName: 'Pathless Manager',
    });
    const report = await createWorkforceUser(fixture, {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'pathless-report@example.com',
      displayName: 'Pathless Report',
    });
    const patched = await patchUser(
      fixture,
      `/scim/v2/Users/${encodeURIComponent(report.id)}?attributes=${encodeURIComponent(ENTERPRISE)}`,
      [
        {
          op: 'Replace',
          value: {
            [ENTERPRISE]: { employeeNumber: 'E-204', department: 'Finance', manager: { value: manager.id } },
          },
        },
      ],
    );
    const enterprise = { employeeNumber: 'E-204', department: 'Finance', manager: { value: manager.id } };
    expect(patched).toMatchObject({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      id: report.id,
      [ENTERPRISE]: enterprise,
    });
    expect(await storedAttributes(report.id)).toMatchObject({
      schemas: [SCIM_USER_SCHEMA, ENTERPRISE],
      enterprise,
    });
  });
});
