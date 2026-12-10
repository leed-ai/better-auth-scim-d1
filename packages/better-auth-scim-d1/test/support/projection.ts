// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-projection.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMConnectionOptions } from '../../src/configuration.ts';
import type { SCIMProjectedUserState } from '../../src/hook-types.ts';
import { testDatabase } from './database.ts';

export const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User' as const;
export const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group' as const;
export const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp' as const;
export const DOMAIN = 'workspace-acme';

/** A static connection in the shared test provisioning domain. */
export function connection(id: string, token: string): SCIMConnectionOptions {
  return { id, provisioningDomainId: DOMAIN, credentials: [{ type: 'bearer', id: token, token }] };
}

/** The header that authenticates as a static connection's credential. */
export function bearer(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}

/** Collects the states `projection.reconcileUser` receives. */
export function recordProjections(): {
  states: SCIMProjectedUserState[];
  reconcileUser: (state: SCIMProjectedUserState) => void;
} {
  const states: SCIMProjectedUserState[] = [];
  return { states, reconcileUser: (state) => void states.push(state) };
}

/** A connection binding row, as a connection that has written before stores it. */
export async function seedBinding(
  id: string,
  fields: Readonly<Record<string, string | number | null>> = {},
): Promise<void> {
  const row: Record<string, string | number | null> = {
    id,
    provisioning_domain_id: DOMAIN,
    status: 'active',
    revision: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    ...fields,
  };
  const columns = Object.keys(row);
  await testDatabase()
    .prepare(
      `INSERT INTO scim_connection (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    )
    .bind(...Object.values(row))
    .run();
}

const ATTRIBUTES = (email: string) =>
  JSON.stringify({
    schemas: [USER_SCHEMA],
    name: { formatted: email },
    emails: [{ value: email, primary: true }],
  });

const SEEDED_AT = '2026-01-01T00:00:00.000Z';

/** Statements that insert a Better Auth user and its subject, as an earlier provisioning run left them. */
export function seedUserStatements(userId: string): D1PreparedStatement[] {
  const database = testDatabase();
  return [
    database
      .prepare(
        'INSERT INTO "user" (id, name, email, emailVerified, image, createdAt, updatedAt) VALUES (?, ?, ?, 1, NULL, ?, ?)',
      )
      .bind(userId, userId, `${userId}@example.com`, SEEDED_AT, SEEDED_AT),
    database
      .prepare(
        'INSERT INTO scim_subject (user_id, profile_source_id, revision, created_at, updated_at) VALUES (?, NULL, 0, ?, ?)',
      )
      .bind(userId, SEEDED_AT, SEEDED_AT),
  ];
}

/** A statement that inserts an active SCIM User of a connection linked to a Better Auth user. */
export function seedSCIMUserStatement(id: string, connectionId: string, userId: string): D1PreparedStatement {
  const email = `${id}@example.com`;
  return testDatabase()
    .prepare(
      "INSERT INTO scim_user (id, connection_id, provisioning_domain_id, user_id, user_name, user_name_key, external_id, primary_email, email_values, work_email_values, display_name, display_name_key, attributes, active, order_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, '||', ?, ?, ?, 1, ?, ?, ?)",
    )
    .bind(
      id,
      connectionId,
      DOMAIN,
      userId,
      email,
      email,
      email,
      `|${email}|`,
      email,
      email,
      ATTRIBUTES(email),
      `${connectionId}:${id}`,
      SEEDED_AT,
      SEEDED_AT,
    );
}

/**
 * Seeds Better Auth users `user-000`, `user-001`, ... each with an active SCIM User
 * `scim-user-000`, ... of the connection and a subject.
 */
export async function seedProvisionedUsers(count: number, connectionId: string, from = 0): Promise<string[]> {
  const userIds = Array.from(
    { length: count },
    (_, offset) => `user-${(from + offset).toString().padStart(3, '0')}`,
  );
  await testDatabase().batch(
    userIds.flatMap((userId) => [
      ...seedUserStatements(userId),
      seedSCIMUserStatement(userId.replace('user-', 'scim-user-'), connectionId, userId),
    ]),
  );
  return userIds;
}

/** The stored binding row of a connection. */
export async function bindingRow(id: string): Promise<Record<string, unknown> | null> {
  return await testDatabase().prepare('SELECT * FROM scim_connection WHERE id = ?').bind(id).first();
}
