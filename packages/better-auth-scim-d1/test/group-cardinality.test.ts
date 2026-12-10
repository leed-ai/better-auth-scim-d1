// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-group-cardinality.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { SCIM_MAX_GROUP_MEMBERS } from '../src/group-schemas.ts';
import {
  createGroupFixture,
  GROUP_SCHEMA,
  type GroupFixture,
  memberIdsOf,
  seedMemberships,
  seedProvisionedIdentities,
} from './support/group-fixture.ts';
import { persisted } from './support/persisted.ts';

function createMemberReferences(count: number, prefix = 'candidate') {
  return Array.from({ length: count }, (_, index) => ({ value: `${prefix}-${index}` }));
}

/** A Group whose stored members, seeded past the API, number `memberCount`. */
async function createGroupWithPersistedMembers(
  fixture: GroupFixture,
  displayName: string,
  memberCount: number,
) {
  const group = await fixture.createGroup(displayName);
  await seedMemberships(
    group.id,
    await seedProvisionedIdentities(memberCount, `${displayName.toLowerCase()}-persisted`),
  );
  return group;
}

function expectCardinalityError(error: unknown, expectSCIMType = true) {
  expect(error).toMatchObject({
    statusCode: 400,
    body: expect.objectContaining({ status: '400', ...(expectSCIMType ? { scimType: 'invalidValue' } : {}) }),
  });
}

async function groupRow(groupId: string) {
  return (await persisted.scimGroups()).find((group) => group['id'] === groupId);
}

describe('SCIM Group direct-member cardinality', () => {
  it('rejects an over-limit Group create without writing the Group', async () => {
    const fixture = await createGroupFixture();
    const error: unknown = await fixture.api
      .createSCIMGroup({
        body: {
          schemas: [GROUP_SCHEMA],
          displayName: 'Engineering',
          members: createMemberReferences(SCIM_MAX_GROUP_MEMBERS + 1),
        },
        headers: fixture.headers,
      })
      .catch((caught: unknown) => caught);
    expectCardinalityError(error, false);
    expect(await persisted.scimGroups()).toEqual([]);
    expect(await persisted.scimGroupMembers()).toEqual([]);
  });

  it('rejects an over-limit Group replacement without partial writes', async () => {
    const fixture = await createGroupFixture();
    const user = await fixture.createUser('ada@example.com');
    const group = await fixture.createGroup('Engineering', [user.id]);
    const error: unknown = await fixture.api
      .replaceSCIMGroup({
        params: { groupId: group.id },
        body: {
          schemas: [GROUP_SCHEMA],
          displayName: 'Renamed Engineering',
          members: createMemberReferences(SCIM_MAX_GROUP_MEMBERS + 1),
        },
        headers: fixture.headers,
      })
      .catch((caught: unknown) => caught);
    expectCardinalityError(error, false);
    expect(await groupRow(group.id)).toMatchObject({ displayName: 'Engineering' });
    expect(await persisted.scimGroupMembers()).toEqual([
      expect.objectContaining({ groupId: group.id, scimUserId: user.id }),
    ]);
  });

  it('rejects an over-limit membership add without partial writes', async () => {
    const fixture = await createGroupFixture();
    const user = await fixture.createUser('ada@example.com');
    const group = await fixture.createGroup('Engineering');
    await seedMemberships(group.id, await seedProvisionedIdentities(SCIM_MAX_GROUP_MEMBERS, 'existing'));
    const before = await groupRow(group.id);
    const error: unknown = await fixture
      .patchMembers(group.id, 'add', [user.id])
      .catch((caught: unknown) => caught);
    expectCardinalityError(error);
    const members = await memberIdsOf(group.id);
    expect(members).toHaveLength(SCIM_MAX_GROUP_MEMBERS);
    expect(members).not.toContain(user.id);
    expect(await groupRow(group.id)).toEqual(before);
  });

  it('bounds a Group response when persisted state violates the invariant', async () => {
    const fixture = await createGroupFixture();
    const group = await createGroupWithPersistedMembers(fixture, 'Engineering', SCIM_MAX_GROUP_MEMBERS + 1);
    await expect(
      fixture.api.getSCIMGroup({ params: { groupId: group.id }, headers: fixture.headers }),
    ).rejects.toMatchObject({
      statusCode: 500,
      body: expect.objectContaining({ status: '500' }),
    });
  });

  it('empties and deletes Groups whose persisted state violates the invariant', async () => {
    const fixture = await createGroupFixture();
    const replaced = await createGroupWithPersistedMembers(
      fixture,
      'Engineering',
      SCIM_MAX_GROUP_MEMBERS + 10,
    );
    const deleted = await createGroupWithPersistedMembers(fixture, 'Platform', SCIM_MAX_GROUP_MEMBERS + 10);
    await fixture.api.replaceSCIMGroup({
      params: { groupId: replaced.id },
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering', members: [] },
      headers: fixture.headers,
    });
    await fixture.api.deleteSCIMGroup({ params: { groupId: deleted.id }, headers: fixture.headers });
    expect(await persisted.scimGroupMembers()).toEqual([]);
    expect((await persisted.scimGroups()).map((group) => group['id'])).toEqual([replaced.id]);
  });

  it('serializes concurrent additions before enforcing the member limit', async () => {
    const fixture = await createGroupFixture();
    const first = await fixture.createUser('first@example.com');
    const second = await fixture.createUser('second@example.com');
    const group = await fixture.createGroup('Engineering');
    await seedMemberships(group.id, await seedProvisionedIdentities(SCIM_MAX_GROUP_MEMBERS - 1, 'existing'));
    const mutations = await Promise.allSettled(
      [first.id, second.id].map(
        async (scimUserId) => await fixture.patchMembers(group.id, 'add', [scimUserId]),
      ),
    );
    expect(mutations.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(mutations.find((mutation) => mutation.status === 'rejected')).toMatchObject({
      status: 'rejected',
      reason: { statusCode: 400, body: expect.objectContaining({ status: '400', scimType: 'invalidValue' }) },
    });
    expect(await memberIdsOf(group.id)).toHaveLength(SCIM_MAX_GROUP_MEMBERS);
    await expect(
      fixture.api.getSCIMGroup({ params: { groupId: group.id }, headers: fixture.headers }),
    ).resolves.toMatchObject({
      id: group.id,
    });
    expect(await persisted.guards()).toEqual([]);
  });
});
