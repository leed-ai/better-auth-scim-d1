// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-active-normalization.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { expect } from 'vite-plus/test';

import type { SCIMProjectedUserState } from '../../src/hook-types.ts';
import { createTestAuth, scimHeaders } from './auth.ts';
import { persisted } from './persisted.ts';
import { SCIM_ERROR_SCHEMA, SCIM_MEDIA_TYPE, SCIM_USER_SCHEMA } from './scim-http.ts';

export const ACTIVE_TOKEN = 'active-normalization-token';

export interface SCIMUserResponse {
  id: string;
  active: boolean;
}

/** An instance with one static connection, optionally observing every projected state. */
export async function createActiveInstance(onProjected?: (state: SCIMProjectedUserState) => void) {
  const instance = await createTestAuth({
    connections: [
      {
        id: 'active-normalization',
        credentials: [{ type: 'bearer', id: 'active-normalization-token', token: ACTIVE_TOKEN }],
      },
    ],
    ...(onProjected
      ? {
          projection: {
            reconcileUser(state: SCIMProjectedUserState) {
              onProjected(state);
            },
          },
        }
      : {}),
  });
  const send = async (url: string, method = 'GET', body?: unknown) =>
    await instance.fetch(url, {
      method,
      headers: scimHeaders(ACTIVE_TOKEN),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { ...instance, send, usersURL: `${instance.baseURL}/api/auth/scim/v2/Users` };
}

export type ActiveInstance = Awaited<ReturnType<typeof createActiveInstance>>;

/** Creates a User with a work email equal to its userName. */
export async function createActiveUser(
  instance: ActiveInstance,
  active: boolean,
  userName: string,
): Promise<SCIMUserResponse> {
  const response = await instance.send(instance.usersURL, 'POST', {
    schemas: [SCIM_USER_SCHEMA],
    externalId: `directory-${userName}`,
    userName,
    displayName: 'Provisioned User',
    emails: [{ value: userName, type: 'work', primary: true }],
    active,
  });
  expect(response.status).toBe(201);
  return await response.json<SCIMUserResponse>();
}

/** Every row a User mutation could write. */
export async function readPersistentMutationState() {
  const [users, sessions, bindings, subjects, scimUsers, groups, memberships, grants, tombstones] =
    await Promise.all([
      persisted.users(),
      persisted.sessions(),
      persisted.scimConnections(),
      persisted.scimSubjects(),
      persisted.scimUsers(),
      persisted.scimGroups(),
      persisted.scimGroupMembers(),
      persisted.scimGrants(),
      persisted.scimTombstones(),
    ]);
  return { users, sessions, bindings, subjects, scimUsers, groups, memberships, grants, tombstones };
}

export async function expectSCIMMutationError(response: Response, scimType: string): Promise<void> {
  expect(response.status).toBe(400);
  expect(response.headers.get('content-type')).toBe(SCIM_MEDIA_TYPE);
  expect(await response.json()).toMatchObject({ schemas: [SCIM_ERROR_SCHEMA], status: '400', scimType });
}
