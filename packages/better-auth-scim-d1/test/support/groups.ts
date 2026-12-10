// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-groups-v2.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { createTestAuth } from './auth.ts';
import { persisted } from './persisted.ts';

export const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

/** The bearer header of a connection created by {@link createGroupsInstance}. */
export function bearer(connectionId: string): { authorization: string } {
  return { authorization: `Bearer ${connectionId}-token` };
}

/** A test instance with one static connection per id, each with the token `<id>-token`. */
export async function createGroupsInstance(connectionIds: readonly string[] = ['workforce']) {
  const instance = await createTestAuth({
    connections: connectionIds.map((id) => ({
      id,
      credentials: [{ type: 'bearer', id: `${id}-token`, token: `${id}-token` }],
    })),
  });
  const { api } = instance;
  const createUser = async (userName: string, connectionId = connectionIds[0] ?? 'workforce', extra = {}) =>
    await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName, ...extra },
      headers: bearer(connectionId),
    });
  return { ...instance, createUser };
}

/** The stored row of one Group, or undefined. */
export async function groupRow(groupId: string) {
  return (await persisted.scimGroups()).find((row) => row['id'] === groupId);
}

/** The SCIM User ids stored as direct members of one Group. */
export async function memberIds(groupId: string): Promise<unknown[]> {
  return (await persisted.scimGroupMembers())
    .filter((row) => row['groupId'] === groupId)
    .map((row) => row['scimUserId']);
}
