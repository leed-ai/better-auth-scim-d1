// SPDX-License-Identifier: MIT
import type { SCIMProjection } from '../../src/hook-types.ts';
import { createTestAuth, type TestSCIMOptions } from './auth.ts';

export const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group' as const;
export const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User' as const;
export const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp' as const;
export const GROUP_RACE_TOKEN = 'group-race-token';
export const groupRaceHeaders = { authorization: `Bearer ${GROUP_RACE_TOKEN}` };

/**
 * A concurrent commit, injected once between a Group request's reads and its batch:
 * `projection.reconcileUser` runs for each affected member while the request is deciding, so what
 * the armed callback commits lands after the request read and before it writes.
 */
export function createGroupRace() {
  let armed: (() => Promise<unknown>) | undefined;
  let calls = 0;
  const projection: SCIMProjection = {
    async reconcileUser() {
      calls += 1;
      const run = armed;
      armed = undefined;
      if (run) await run();
    },
  };
  return {
    projection,
    arm(callback: () => Promise<unknown>) {
      armed = callback;
    },
    calls: () => calls,
  };
}

/** One connection (`workforce`) with the race's projection, and one provisioned member. */
export async function createGroupRaceFixture(scim: Partial<TestSCIMOptions> = {}) {
  const race = createGroupRace();
  const instance = await createTestAuth({
    connections: [
      { id: 'workforce', credentials: [{ type: 'bearer', id: GROUP_RACE_TOKEN, token: GROUP_RACE_TOKEN }] },
    ],
    projection: race.projection,
    ...scim,
  });
  const member = await instance.api.createSCIMUser({
    body: { schemas: [USER_SCHEMA], userName: 'member@example.com' },
    headers: groupRaceHeaders,
  });
  const createGroup = async (displayName: string, members: readonly string[] = [member.id]) =>
    await instance.api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName, members: members.map((value) => ({ value })) },
      headers: groupRaceHeaders,
    });
  return { ...instance, race, member, createGroup };
}
