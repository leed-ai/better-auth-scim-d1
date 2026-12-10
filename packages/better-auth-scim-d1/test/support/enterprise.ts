// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-enterprise-user.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMCanonicalUser, SCIMEnterpriseUser } from '../../src/user-resource-types.ts';
import { createTestAuth } from './auth.ts';
import { persisted } from './persisted.ts';
import type { SCIM_ENTERPRISE_USER_SCHEMA } from './scim-http.ts';
import { scimInit } from './scim-http.ts';

export type EnterpriseToken = 'partners-token' | 'workforce-token';

export interface SCIMUserResponse {
  schemas: string[];
  id: string;
  externalId?: string;
  userName: string;
  displayName: string;
  name: Record<string, string | undefined>;
  title?: string;
  phoneNumbers?: { value: string; type?: string; primary?: boolean }[];
  addresses?: Record<string, string | boolean | undefined>[];
  roles?: { value: string; display?: string; type?: string; primary?: boolean }[];
  entitlements?: { value: string; display?: string; type?: string; primary?: boolean }[];
  [SCIM_ENTERPRISE_USER_SCHEMA]?: SCIMEnterpriseUser;
}

/** Two static connections, `workforce` and `partners`, and every resource `identity.resolveUser` saw. */
export async function createEnterpriseFixture() {
  const resolvedUsers: SCIMCanonicalUser[] = [];
  const instance = await createTestAuth({
    connections: [
      { id: 'workforce', credentials: [{ type: 'bearer', id: 'workforce-token', token: 'workforce-token' }] },
      { id: 'partners', credentials: [{ type: 'bearer', id: 'partners-token', token: 'partners-token' }] },
    ],
    identity: {
      resolveUser({ resource }) {
        resolvedUsers.push(resource);
        return { action: 'create' };
      },
    },
  });
  const send = async (
    path: string,
    options: { method?: 'GET' | 'PATCH' | 'POST' | 'PUT'; token?: EnterpriseToken; body?: unknown } = {},
  ) => await instance.request(path, scimInit(options));
  return { ...instance, resolvedUsers, send };
}

export type EnterpriseFixture = Awaited<ReturnType<typeof createEnterpriseFixture>>;

/** Creates a User over the workforce connection and returns the resource. */
export async function createWorkforceUser(
  fixture: EnterpriseFixture,
  body: unknown,
): Promise<SCIMUserResponse> {
  const response = await fixture.send('/scim/v2/Users', { method: 'POST', token: 'workforce-token', body });
  if (response.status !== 201)
    throw new Error(`Expected 201, got ${response.status}: ${await response.text()}`);
  return await response.json<SCIMUserResponse>();
}

/** The stored canonical attribute payload of a SCIM User, parsed. */
export async function storedAttributes(scimUserId: string): Promise<unknown> {
  return JSON.parse(await storedAttributesText(scimUserId));
}

/** The stored canonical attribute payload of a SCIM User, as stored. */
export async function storedAttributesText(scimUserId: string): Promise<string> {
  const user = (await persisted.scimUsers()).find((candidate) => candidate.id === scimUserId);
  if (!user) throw new Error('Expected a persisted SCIM User');
  return user.serializedAttributes;
}
