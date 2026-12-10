// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-group-patch-delta.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createGroupFixture, GROUP_PATCH_SCHEMA, memberIdsOf } from './support/group-fixture.ts';
import { persisted } from './support/persisted.ts';
import { scimHeaders } from './support/auth.ts';

describe('SCIM incremental Group PATCH', () => {
  it('returns the updated resource and reconciles only the membership delta', async () => {
    const reconciledUserIds: string[] = [];
    const fixture = await createGroupFixture({
      projection: { reconcileUser: ({ userId }) => void reconciledUserIds.push(userId) },
    });
    const first = await fixture.createUser('first@example.com');
    const second = await fixture.createUser('second@example.com');
    const added = await fixture.createUser('added@example.com');
    const group = await fixture.createGroup('Engineering', [first.id, second.id]);
    reconciledUserIds.length = 0;

    const response = await fixture.request(`/scim/v2/Groups/${group.id}`, {
      method: 'PATCH',
      headers: scimHeaders('test-scim-token'),
      body: JSON.stringify({
        schemas: [GROUP_PATCH_SCHEMA],
        Operations: [{ op: 'add', path: 'members', value: [{ value: added.id }] }],
      }),
    });
    const addedSource = (await persisted.scimUsers()).find((source) => source.id === added.id);
    if (!addedSource) throw new Error('Expected the added SCIM User');

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toContain(`/Groups/${group.id}`);
    expect(await response.json()).toMatchObject({
      id: group.id,
      members: expect.arrayContaining([expect.objectContaining({ value: added.id })]),
    });
    expect(reconciledUserIds).toEqual([addedSource.userId]);
    expect(await memberIdsOf(group.id)).toHaveLength(3);

    const before = (await persisted.scimGroups()).find((candidate) => candidate['id'] === group.id);
    reconciledUserIds.length = 0;
    await fixture.patchMembers(group.id, 'add', [added.id]);

    expect((await persisted.scimGroups()).find((candidate) => candidate['id'] === group.id)).toEqual(before);
    expect(reconciledUserIds).toEqual([]);
  });

  it('rolls back every write when the Group projection hook fails', async () => {
    let rejectProjection = false;
    const fixture = await createGroupFixture({
      projection: {
        reconcileUser() {
          if (rejectProjection) throw new Error('Application projection failed');
          return undefined;
        },
      },
    });
    const user = await fixture.createUser('rollback@example.com', 'Before projection failure');
    const group = await fixture.createGroup('rollback-group');
    rejectProjection = true;

    await expect(fixture.patchMembers(group.id, 'add', [user.id])).rejects.toThrow(
      'SCIM projection reconciliation failed',
    );

    expect((await persisted.users()).map((row) => row['name'])).toEqual(['Before projection failure']);
    expect(await memberIdsOf(group.id)).toEqual([]);
    expect(await persisted.guards()).toEqual([]);
  });

  it('rolls back the statements a projection hook returned when one of them fails in the batch', async () => {
    let rejectProjection = false;
    const fixture = await createGroupFixture({
      projection: {
        reconcileUser(state, context) {
          if (!rejectProjection) return undefined;
          return [
            context.database
              .prepare('UPDATE "user" SET name = ? WHERE id = ?')
              .bind('Projection write that must roll back', state.userId),
            context.database
              .prepare('INSERT INTO missing_projection_table (user_id) VALUES (?)')
              .bind(state.userId),
          ];
        },
      },
    });
    const user = await fixture.createUser('rollback@example.com', 'Before projection failure');
    const group = await fixture.createGroup('rollback-group');
    rejectProjection = true;

    await expect(fixture.patchMembers(group.id, 'add', [user.id])).rejects.toThrow(
      /missing_projection_table/,
    );

    expect((await persisted.users()).map((row) => row['name'])).toEqual(['Before projection failure']);
    expect(await memberIdsOf(group.id)).toEqual([]);
    expect(await persisted.scimGrants()).toEqual([]);
    expect(await persisted.guards()).toEqual([]);
  });
});
