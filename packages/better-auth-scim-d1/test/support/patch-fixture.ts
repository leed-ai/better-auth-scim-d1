// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-user-patch.test.ts, scim-null-attributes.test.ts and scim-attribute-names.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { expect } from 'vite-plus/test';

import { BASE_URL, createTestAuth } from './auth.ts';
import { persisted } from './persisted.ts';

export const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const SCIM_ENTERPRISE_USER_SCHEMA = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
export const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const SCIM_MEDIA_TYPE = 'application/scim+json';
const SCIM_TOKEN = 'test-scim-token';

/** A User carrying core, Enterprise and multi-valued attributes, for tests that clear them. */
export const fullUser = {
  schemas: [SCIM_USER_SCHEMA, SCIM_ENTERPRISE_USER_SCHEMA],
  userName: 'ada@example.com',
  externalId: 'ada',
  title: 'Engineer',
  name: { formatted: 'Ada Lovelace', givenName: 'Ada', familyName: 'Lovelace', middleName: 'Countess' },
  emails: [{ value: 'ada@example.com', type: 'work', primary: true }],
  addresses: [{ type: 'work', streetAddress: '1 Main St', locality: 'London' }],
  [SCIM_ENTERPRISE_USER_SCHEMA]: {
    department: 'R&D',
    manager: { value: 'manager-1', displayName: 'Charles' },
  },
};

/** A SCIM resource or error body as the tests read it. */
export interface SCIMResource {
  id: string;
  userName?: string;
  displayName?: string;
  externalId?: string;
  title?: string;
  active?: boolean;
  name?: Record<string, string>;
  emails?: Record<string, unknown>[];
  addresses?: Record<string, unknown>[];
  members?: { value: string }[];
  detail?: string;
  scimType?: string;
  [SCIM_ENTERPRISE_USER_SCHEMA]?: Record<string, unknown>;
}

/** The stored SCIM User and the Better Auth user it is linked to. */
export async function getPersistedUser(scimUserId: string) {
  const scimUser = (await persisted.scimUsers()).find((candidate) => candidate.id === scimUserId);
  if (!scimUser) throw new Error('Expected a persisted SCIM User');
  const user = (await persisted.users()).find((candidate) => candidate['id'] === scimUser.userId);
  if (!user) throw new Error('Expected a backing Better Auth User');
  return { scimUser, user };
}

/**
 * One connection (`workforce`) whose `identity.resolveUser` always creates, with helpers that send
 * SCIM requests through Better Auth's handler, call the endpoints through `auth.api`, and read the
 * stored SCIM User and its Better Auth user back.
 */
export async function createPatchFixture() {
  let identityResolutionCount = 0;
  const instance = await createTestAuth({
    connections: [{ id: 'workforce', credentials: [{ type: 'bearer', id: SCIM_TOKEN, token: SCIM_TOKEN }] }],
    identity: {
      resolveUser() {
        identityResolutionCount += 1;
        return { action: 'create' };
      },
    },
  });
  const headers = { authorization: `Bearer ${SCIM_TOKEN}` };

  async function send(
    method: 'GET' | 'PATCH' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; resource: SCIMResource }> {
    const requestHeaders = new Headers({ accept: SCIM_MEDIA_TYPE, ...headers });
    if (body !== undefined) requestHeaders.set('content-type', SCIM_MEDIA_TYPE);
    const response = await instance.fetch(`${BASE_URL}/api/auth/scim/v2${path}`, {
      method,
      headers: requestHeaders,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, resource: await response.json<SCIMResource>() };
  }

  async function createUser(body: Record<string, unknown>, schemas: readonly string[] = [SCIM_USER_SCHEMA]) {
    const { status, resource } = await send('POST', '/Users', { schemas, ...body });
    expect({ status: status, sent: resource }).toMatchObject({ status: 201 });
    return resource;
  }

  async function patch(resourcePath: string, operations: unknown[]) {
    return await send('PATCH', resourcePath, { schemas: [SCIM_PATCH_SCHEMA], Operations: operations });
  }

  return {
    ...instance,
    headers,
    send,
    createUser,
    patch,
    getPersistedUser,
    getIdentityResolutionCount: () => identityResolutionCount,
  };
}
