// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-groups-v2.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  bearer,
  createGroupsInstance,
  GROUP_SCHEMA,
  groupRow,
  memberIds,
  PATCH_SCHEMA,
} from './support/groups.ts';
import { persisted } from './support/persisted.ts';

const headers = bearer('workforce');
type Operation = { op: string; path?: string; value?: unknown };

async function setUp() {
  const instance = await createGroupsInstance();
  const patch = async (groupId: string, operations: readonly Operation[]) =>
    await instance.api.patchSCIMGroup({
      params: { groupId },
      body: { schemas: [PATCH_SCHEMA], Operations: [...operations] },
      headers,
    });
  const get = async (groupId: string) => await instance.api.getSCIMGroup({ params: { groupId }, headers });
  return { ...instance, patch, get };
}

describe('SCIM Group PATCH', () => {
  it('applies ordered Okta-style Group membership PATCH operations', async () => {
    const { api, createUser, patch, get } = await setUp();
    const memberA = await createUser('ada@example.com');
    const memberB = await createUser('grace@example.com');
    const group = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering', members: [{ value: memberA.id }] },
      headers,
    });

    await patch(group.id, [
      {
        op: 'replace',
        path: 'urn:ietf:params:scim:schemas:core:2.0:Group:displayName',
        value: 'Qualified Engineering',
      },
      {
        op: 'add',
        path: 'urn:ietf:params:scim:schemas:core:2.0:Group:members',
        value: [{ value: memberB.id }],
      },
    ]);
    const afterAdd = await get(group.id);
    const membershipsAfterAdd = await memberIds(group.id);

    await patch(group.id, [
      { op: 'remove', path: `urn:ietf:params:scim:schemas:core:2.0:Group:members[value eq "${memberA.id}"]` },
    ]);
    const afterRemove = await get(group.id);

    expect(afterAdd.members?.map((member) => member.value)).toEqual(
      expect.arrayContaining([memberA.id, memberB.id]),
    );
    expect(afterAdd.members).toHaveLength(2);
    expect(afterAdd.displayName).toBe('Qualified Engineering');
    expect(membershipsAfterAdd).toEqual(expect.arrayContaining([memberA.id, memberB.id]));
    expect(membershipsAfterAdd).toHaveLength(2);
    expect(afterRemove.members?.map((member) => member.value)).toEqual([memberB.id]);
    expect(afterRemove.displayName).toBe('Qualified Engineering');
    expect(await memberIds(group.id)).toEqual([memberB.id]);
  });

  it('removes Entra-style Group members from a value list', async () => {
    const { api, createUser, patch, get } = await setUp();
    const memberA = await createUser('ada@example.com');
    const memberB = await createUser('grace@example.com');
    const group = await api.createSCIMGroup({
      body: {
        schemas: [GROUP_SCHEMA],
        displayName: 'Engineering',
        members: [{ value: memberA.id }, { value: memberB.id }],
      },
      headers,
    });

    await patch(group.id, [{ op: 'remove', path: 'members', value: [{ value: memberA.id }] }]);

    expect((await get(group.id)).members?.map((member) => member.value)).toEqual([memberB.id]);
    expect(await memberIds(group.id)).toEqual([memberB.id]);
  });

  it('patches Group attributes without conflating them with membership policy', async () => {
    const { api, patch, get } = await setUp();
    const group = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], externalId: 'directory-engineering', displayName: 'Engineering' },
      headers,
    });

    await patch(group.id, [
      { op: 'replace', value: { id: group.id, displayName: 'Platform' } },
      { op: 'remove', path: 'externalId' },
    ]);
    const patched = await get(group.id);
    const row = await groupRow(group.id);

    expect(patched).toMatchObject({ id: group.id, displayName: 'Platform', members: [] });
    expect(patched).not.toHaveProperty('externalId');
    expect(row).toMatchObject({ displayName: 'Platform' });
    expect(row?.['externalId']).toBeNull();
    expect(await persisted.scimGrants()).toEqual([]);
  });

  /** @see https://learn.microsoft.com/en-us/entra/identity/app-provisioning/use-scim-to-provision-users-and-groups */
  it("applies Microsoft Entra's array-wrapped Group Replace Attributes PATCH", async () => {
    const { api, patch, get } = await setUp();
    const group = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], externalId: 'directory-engineering', displayName: 'Engineering' },
      headers,
    });

    await patch(group.id, [
      { op: 'Replace', path: 'displayName', value: ['Platform'] },
      { op: 'Replace', path: 'externalId', value: ['directory-platform'] },
    ]);

    expect(await get(group.id)).toMatchObject({
      id: group.id,
      displayName: 'Platform',
      externalId: 'directory-platform',
    });
  });

  /** @see https://learn.microsoft.com/en-us/entra/identity/app-provisioning/use-scim-to-provision-users-and-groups */
  it('accepts an empty Operations array as a no-op Group PATCH', async () => {
    const { api, patch, get } = await setUp();
    const group = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'No Op Group' },
      headers,
    });
    const before = await groupRow(group.id);

    await patch(group.id, []);

    expect(await get(group.id)).toMatchObject({ displayName: 'No Op Group' });
    expect(await groupRow(group.id)).toEqual(before);
  });
});
