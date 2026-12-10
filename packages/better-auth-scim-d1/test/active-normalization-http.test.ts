// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-active-normalization.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  createActiveInstance,
  createActiveUser,
  type SCIMUserResponse,
} from './support/active-normalization.ts';
import { persisted } from './support/persisted.ts';
import { SCIM_PATCH_SCHEMA, SCIM_USER_SCHEMA } from './support/scim-http.ts';

type StringActiveScenario = 'create' | 'replace' | 'path-patch' | 'pathless-patch' | 'schema-qualified-patch';

async function persistedActive(scimUserId: string): Promise<unknown> {
  return (await persisted.scimUsers()).find((user) => user.id === scimUserId)?.active;
}

describe('SCIM User active HTTP normalization', () => {
  it.each([
    { scenario: 'create', active: 'False', expected: false, expectedStatus: 201 },
    { scenario: 'replace', active: 'True', expected: true, expectedStatus: 200 },
    { scenario: 'path-patch', active: 'false', expected: false, expectedStatus: 200 },
    { scenario: 'pathless-patch', active: 'TRUE', expected: true, expectedStatus: 200 },
    { scenario: 'schema-qualified-patch', active: 'FaLsE', expected: false, expectedStatus: 200 },
  ] satisfies {
    scenario: StringActiveScenario;
    active: string;
    expected: boolean;
    expectedStatus: number;
  }[])(
    'normalizes $scenario string active values at the real HTTP ingress',
    async ({ scenario, active, expected, expectedStatus }) => {
      const instance = await createActiveInstance();
      const userName = `${scenario}@example.com`;
      const resourceBody = {
        schemas: [SCIM_USER_SCHEMA],
        externalId: `entra-${scenario}`,
        userName,
        displayName: 'Entra Active User',
        emails: [{ value: userName, type: 'work', primary: true }],
        active,
      };
      let userId: string;
      let response: Response;

      if (scenario === 'create') {
        response = await instance.send(instance.usersURL, 'POST', resourceBody);
        userId = (await response.clone().json<SCIMUserResponse>()).id;
      } else {
        const user = await createActiveUser(instance, !expected, userName);
        userId = user.id;
        const userURL = `${instance.usersURL}/${encodeURIComponent(user.id)}`;
        if (scenario === 'replace') {
          response = await instance.send(userURL, 'PUT', resourceBody);
        } else {
          const path =
            scenario === 'pathless-patch'
              ? undefined
              : scenario === 'schema-qualified-patch'
                ? `${SCIM_USER_SCHEMA}:active`
                : 'active';
          response = await instance.send(userURL, 'PATCH', {
            schemas: [SCIM_PATCH_SCHEMA],
            Operations: [
              path ? { op: 'replace', path, value: active } : { op: 'replace', value: { active } },
            ],
          });
        }
      }

      expect(response.status).toBe(expectedStatus);
      const resourceResponse = await instance.send(`${instance.usersURL}/${encodeURIComponent(userId)}`);
      expect(resourceResponse.status).toBe(200);
      const resource = await resourceResponse.json<SCIMUserResponse>();
      expect(resource.active).toBe(expected);
      expect(typeof resource.active).toBe('boolean');
      const stored = await persistedActive(userId);
      expect(stored).toBe(expected);
      expect(typeof stored).toBe('boolean');
    },
  );

  it('preserves native Boolean provider requests', async () => {
    const instance = await createActiveInstance();
    const response = await instance.send(instance.usersURL, 'POST', {
      schemas: [SCIM_USER_SCHEMA],
      externalId: '00u-okta-directory-user',
      userName: 'okta.user@example.com',
      name: { givenName: 'Okta', familyName: 'User' },
      displayName: 'Okta User',
      emails: [{ value: 'okta.user@example.com', type: 'work', primary: true }],
      active: true,
    });
    expect(response.status).toBe(201);
    const resource = await response.json<SCIMUserResponse>();
    expect(resource.active).toBe(true);
    expect(typeof resource.active).toBe('boolean');
    const stored = await persistedActive(resource.id);
    expect(stored).toBe(true);
    expect(typeof stored).toBe('boolean');
  });
});
