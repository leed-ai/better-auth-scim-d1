// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-google-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  GOOGLE_CREATE_ACTIVE_USER,
  GOOGLE_CREATE_SUSPENDED_LATER_USER,
  GOOGLE_SUSPEND_USER,
} from './fixtures/google-requests.ts';
import { createTestAuth } from './support/auth.ts';
import { at, SCIM_MEDIA_TYPE, SCIM_USER_SCHEMA } from './support/scim-http.ts';

const SCIM_TOKEN = 'google-conformance-token';

function createSCIMHeaders(authorization = `Bearer ${SCIM_TOKEN}`): Record<string, string> {
  return { accept: SCIM_MEDIA_TYPE, authorization, 'content-type': SCIM_MEDIA_TYPE };
}

async function readJSON(response: Response): Promise<unknown> {
  return await response.json();
}

async function createTestInstance() {
  const instance = await createTestAuth({
    connections: [
      {
        id: 'google-conformance',
        credentials: [{ type: 'bearer', id: 'google-conformance-token', token: SCIM_TOKEN }],
      },
    ],
  });
  const usersURL = `${instance.baseURL}/api/auth/scim/v2/Users`;
  const groupsURL = `${instance.baseURL}/api/auth/scim/v2/Groups`;
  return { ...instance, usersURL, groupsURL, json: readJSON };
}

/**
 * Google Workspace/Cloud Identity is the SCIM client for its "automated user provisioning" feature.
 * Google publishes no wire-level SCIM specification for the receiving server; these tests encode only
 * the requirements its admin documentation states.
 */
describe('Google Workspace/Cloud Identity automated provisioning client', () => {
  describe('R1 — bearer/access token auth, admin-pasted, no OAuth flow', () => {
    it("accepts the connection's bearer token", async () => {
      const { fetch, usersURL } = await createTestInstance();
      expect((await fetch(usersURL, { headers: createSCIMHeaders() })).status).toBe(200);
    });

    it('rejects a missing or invalid token with 401', async () => {
      const { fetch, usersURL, json } = await createTestInstance();
      const missing = await fetch(usersURL, { headers: createSCIMHeaders('') });
      const stale = await fetch(usersURL, { headers: createSCIMHeaders('Bearer revoked-or-unknown-token') });
      expect(missing.status).toBe(401);
      expect(stale.status).toBe(401);
      expect(at(await json(stale), 'status')).toBe('401');
    });
  });

  describe('R3 — deprovisioning: suspend and hard-delete are independent paths', () => {
    it('hard-deletes a still-active user with no prior deactivation call', async () => {
      const { fetch, usersURL, json } = await createTestInstance();
      const created = await json(
        await fetch(usersURL, {
          method: 'POST',
          headers: createSCIMHeaders(),
          body: JSON.stringify(GOOGLE_CREATE_ACTIVE_USER),
        }),
      );
      expect(at(created, 'active')).toBe(true);
      const userURL = `${usersURL}/${String(at(created, 'id'))}`;
      expect((await fetch(userURL, { method: 'DELETE', headers: createSCIMHeaders() })).status).toBe(204);
      expect((await fetch(userURL, { headers: createSCIMHeaders() })).status).toBe(404);
    });

    it('cleans up group membership on a DELETE arriving long after an earlier suspend', async () => {
      const { fetch, usersURL, groupsURL, json } = await createTestInstance();
      const created = await json(
        await fetch(usersURL, {
          method: 'POST',
          headers: createSCIMHeaders(),
          body: JSON.stringify(GOOGLE_CREATE_SUSPENDED_LATER_USER),
        }),
      );
      const userId = String(at(created, 'id'));
      const group = await json(
        await fetch(groupsURL, {
          method: 'POST',
          headers: createSCIMHeaders(),
          body: JSON.stringify({
            schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
            displayName: 'Suspended then deleted',
            members: [{ value: userId }],
          }),
        }),
      );
      const userURL = `${usersURL}/${userId}`;
      const suspended = await fetch(userURL, {
        method: 'PATCH',
        headers: createSCIMHeaders(),
        body: JSON.stringify(GOOGLE_SUSPEND_USER),
      });
      expect(suspended.status).toBe(200);
      expect((await fetch(userURL, { method: 'DELETE', headers: createSCIMHeaders() })).status).toBe(204);
      expect((await fetch(userURL, { headers: createSCIMHeaders() })).status).toBe(404);
      const groupAfterDelete = await json(
        await fetch(`${groupsURL}/${String(at(group, 'id'))}`, { headers: createSCIMHeaders() }),
      );
      expect(at(groupAfterDelete, 'members')).toEqual([]);
    });
  });

  describe("R5 — attribute mapping is built live from the receiving app's discovered schema", () => {
    it('discovers a complete, accurately-flagged User attribute list', async () => {
      const { fetch, baseURL, json } = await createTestInstance();
      const response = await fetch(
        `${baseURL}/api/auth/scim/v2/Schemas/${encodeURIComponent(SCIM_USER_SCHEMA)}`,
        { headers: createSCIMHeaders() },
      );
      expect(response.status).toBe(200);
      const schema = await json(response);
      const attributes = at(schema, 'attributes');
      const byName = new Map(
        (Array.isArray(attributes) ? attributes : []).map((attribute: unknown) => [
          at(attribute, 'name'),
          attribute,
        ]),
      );
      const subNames = (name: string) => {
        const subAttributes = at(byName.get(name), 'subAttributes');
        return (Array.isArray(subAttributes) ? subAttributes : []).map((sub: unknown) => at(sub, 'name'));
      };
      expect(byName.get('userName')).toMatchObject({ required: true, type: 'string' });
      expect(byName.get('active')).toMatchObject({ type: 'boolean', mutability: 'readWrite' });
      expect(byName.get('emails')).toMatchObject({ multiValued: true });
      expect(subNames('emails')).toEqual(expect.arrayContaining(['value', 'primary']));
      expect(byName.get('name')).toMatchObject({ type: 'complex' });
      expect(subNames('name')).toEqual(expect.arrayContaining(['givenName', 'familyName']));
    });
  });
});
