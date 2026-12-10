// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-http-e2e.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMProjectedUserState } from '../src/hook-types.ts';
import { createTestAuth } from './support/auth.ts';
import { persisted } from './support/persisted.ts';
import { runSCIMLifecycle, type SCIMLifecycleCheckpoint } from './support/scim-lifecycle.ts';

const ROLE = 'billing-manager';
const WITH_ROLE = new Set<SCIMLifecycleCheckpoint>([
  'member-added',
  'member-restored',
  'user-reactivated',
  'reprovisioned-member-added',
]);
const WITH_MEMBERSHIP = new Set<SCIMLifecycleCheckpoint>([...WITH_ROLE, 'user-deactivated']);

async function roles() {
  return (await persisted.users()).map((user) => user['scimTestRole'] ?? null);
}

describe('SCIM HTTP end-to-end', () => {
  /**
   * @see https://github.com/better-auth/better-auth/issues/8549
   */
  it('provisions users and groups through the HTTP handler', async () => {
    const projectedStates: SCIMProjectedUserState[] = [];
    let rejectRoleProjection = false;
    const instance = await createTestAuth(
      {
        connections: [
          {
            id: 'sqlite-workforce',
            provisioningDomainId: 'workspace-sqlite',
            credentials: [{ type: 'bearer', id: 'sqlite-scim-token', token: 'sqlite-scim-token' }],
          },
        ],
        projection: {
          roles: {
            map: ({ source }) => (source.externalId === 'sqlite-finance-admins' ? [ROLE] : []),
            exists: ({ role }) => role === ROLE,
          },
          reconcileUser(state, context) {
            if (rejectRoleProjection && state.grants.some((grant) => grant.role === ROLE)) {
              throw new Error('Injected SCIM role projection failure');
            }
            projectedStates.push({ ...state, sources: [...state.sources], grants: [...state.grants] });
            return [
              context.database
                .prepare('UPDATE "user" SET scimTestRole = ? WHERE id = ?')
                .bind(state.grants[0]?.role ?? null, state.userId),
            ];
          },
        },
      },
      { options: { user: { additionalFields: { scimTestRole: { type: 'string', required: false } } } } },
    );
    const revisions = new Map<SCIMLifecycleCheckpoint, { groups: unknown[]; subjects: unknown[] }>();
    const result = await runSCIMLifecycle({
      fetch: instance.fetch,
      baseURL: instance.baseURL,
      token: 'sqlite-scim-token',
      testId: 'sqlite',
      projectionFailure: {
        enable: () => void (rejectRoleProjection = true),
        disable: () => void (rejectRoleProjection = false),
      },
      async onCheckpoint(checkpoint) {
        const [groups, subjects, memberships, grants] = await Promise.all([
          persisted.scimGroups(),
          persisted.scimSubjects(),
          persisted.scimGroupMembers(),
          persisted.scimGrants(),
        ]);
        revisions.set(checkpoint, {
          groups: groups.map((group) => group['revision']),
          subjects: subjects.map((subject) => subject['revision']),
        });
        expect({ checkpoint, roles: await roles() }).toEqual({
          checkpoint,
          roles: [WITH_ROLE.has(checkpoint) ? ROLE : null],
        });
        expect({ checkpoint, grants: grants.length, memberships: memberships.length }).toEqual({
          checkpoint,
          grants: WITH_ROLE.has(checkpoint) ? 1 : 0,
          memberships: WITH_MEMBERSHIP.has(checkpoint) ? 1 : 0,
        });
      },
    });

    const beforeFailedAdd = revisions.get('group-created');
    expect(beforeFailedAdd?.groups).toHaveLength(1);
    expect(beforeFailedAdd?.subjects).toHaveLength(1);
    expect(revisions.get('failed-add-rolled-back')).toEqual(beforeFailedAdd);

    const grantedAt = projectedStates.findIndex((state) =>
      state.grants.some((grant) => grant.role === ROLE && grant.source.id === result.groupId),
    );
    const revokedAt = projectedStates.findIndex(
      (state, index) => index > grantedAt && state.grants.length === 0,
    );
    const deactivatedAt = projectedStates.findIndex((state, index) => index > revokedAt && !state.active);
    const reactivatedAt = projectedStates.findIndex(
      (state, index) =>
        index > deactivatedAt && state.active && state.grants.some((grant) => grant.role === ROLE),
    );
    expect(grantedAt).toBeGreaterThanOrEqual(0);
    expect(revokedAt).toBeGreaterThan(grantedAt);
    expect(deactivatedAt).toBeGreaterThan(revokedAt);
    expect(projectedStates[deactivatedAt]?.grants).toEqual([]);
    expect(reactivatedAt).toBeGreaterThan(deactivatedAt);

    const users = await persisted.users();
    expect(await instance.database.prepare('SELECT COUNT(*) AS n FROM account').first('n')).toBe(0);
    expect(users).toHaveLength(1);
    expect(await roles()).toEqual([null]);
    expect(await persisted.scimUsers()).toEqual([]);
    expect(await persisted.scimGroups()).toEqual([]);
    expect(await persisted.scimGroupMembers()).toEqual([]);
    expect(await persisted.scimGrants()).toEqual([]);
    const subjects = await persisted.scimSubjects();
    expect(subjects.map((subject) => subject['userId'])).toEqual([users[0]?.['id']]);
    const tombstones = await persisted.scimTombstones();
    expect(tombstones.map((tombstone) => tombstone['userId'])).toEqual([users[0]?.['id']]);
    expect(new Set(projectedStates.map((state) => state.userId))).toEqual(new Set([users[0]?.['id']]));
    expect(await persisted.guards()).toEqual([]);
  });
});
