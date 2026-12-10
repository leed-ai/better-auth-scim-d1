// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-identity-resolution.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { expect } from 'vite-plus/test';

import type { SCIMConnectionOptions } from '../../src/configuration.ts';
import type { SCIMIdentity } from '../../src/hook-types.ts';
import { scimD1 } from '../../src/scim-d1.ts';
import { BASE_URL, createTestAuth, SECRET, type TestSCIMOptions } from './auth.ts';
import { testDatabase } from './database.ts';

export const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User' as const;
export const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp' as const;

export const CONNECTION_A = {
  id: 'workforce-a',
  credentials: [{ type: 'bearer', id: 'connection-a-token', token: 'connection-a-token' }],
} as const satisfies SCIMConnectionOptions;
export const CONNECTION_B = {
  id: 'workforce-b',
  credentials: [{ type: 'bearer', id: 'connection-b-token', token: 'connection-b-token' }],
} as const satisfies SCIMConnectionOptions;

/** The header that authenticates as a static connection's credential. */
export function authorization(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

/** Links every incoming User to an existing Better Auth user without managing its profile. */
export function preserveExistingUser(userId: string): SCIMIdentity {
  return { resolveUser: () => ({ action: 'link', userId, profile: 'preserve' }) };
}

/** A Better Auth instance with the plugin on the test database, emptied and migrated, on connection A unless told otherwise. */
export async function createIdentityFixture(
  scim: Partial<TestSCIMOptions> = {},
  options: Partial<BetterAuthOptions> = {},
) {
  return await createTestAuth({ connections: [CONNECTION_A], ...scim }, { options });
}

/** Inserts an existing Better Auth user, as an application would have created it before SCIM. */
export async function seedBetterAuthUser(
  input: { id?: string; email?: string; name?: string; emailVerified?: boolean } = {},
): Promise<{ id: string; email: string; name: string }> {
  const user = {
    id: input.id ?? 'existing-user',
    email: input.email ?? 'original@example.com',
    name: input.name ?? 'Original Profile',
  };
  const now = new Date().toISOString();
  await testDatabase()
    .prepare(
      'INSERT INTO "user" (id, name, email, emailVerified, image, createdAt, updatedAt) VALUES (?, ?, ?, ?, NULL, ?, ?)',
    )
    .bind(user.id, user.name, user.email, input.emailVerified === false ? 0 : 1, now, now)
    .run();
  return user;
}

/** Inserts a live session for a user. */
export async function seedSession(userId: string, id = 'existing-session'): Promise<void> {
  const now = new Date();
  await testDatabase()
    .prepare(
      'INSERT INTO "session" (id, expiresAt, token, createdAt, updatedAt, ipAddress, userAgent, userId) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)',
    )
    .bind(
      id,
      new Date(now.getTime() + 3_600_000).toISOString(),
      `${id}-token`,
      now.toISOString(),
      now.toISOString(),
      userId,
    )
    .run();
}

/**
 * A second Better Auth instance over the same, already migrated database: the same deployment
 * restarted with different plugin options.
 */
export function createAuthOnSameDatabase(scim: TestSCIMOptions) {
  const database = testDatabase();
  return betterAuth({
    secret: SECRET,
    baseURL: BASE_URL,
    database,
    plugins: [scimD1({ database, ...scim })],
  });
}

/** Asserts a rejected API call carries a SCIM error with this status (and scimType, when given). */
export async function expectSCIMError(
  promise: Promise<unknown>,
  status: number,
  scimType?: string,
): Promise<Record<string, unknown>> {
  const error: unknown = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toMatchObject({
    statusCode: status,
    body: expect.objectContaining({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
      status: String(status),
      ...(scimType === undefined ? {} : { scimType }),
    }),
  });
  return typeof error === 'object' &&
    error !== null &&
    'body' in error &&
    typeof error.body === 'object' &&
    error.body !== null
    ? { ...error.body }
    : {};
}
