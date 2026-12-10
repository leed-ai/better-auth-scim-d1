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

describe('SCIM connection-owned Group replacement, deletion and collection', () => {
  it('replaces a Group and its connection-owned membership set', async () => {
    const { api, createUser } = await createGroupsInstance();
    const headers = bearer('workforce');
    const memberA = await createUser('ada@example.com');
    const memberB = await createUser('grace@example.com');
    const created = await api.createSCIMGroup({
      body: {
        schemas: [GROUP_SCHEMA],
        externalId: 'directory-engineering',
        displayName: 'Engineering',
        members: [{ value: memberA.id }],
      },
      headers,
    });

    const replaced = await api.replaceSCIMGroup({
      params: { groupId: created.id },
      body: { schemas: [GROUP_SCHEMA], displayName: 'Product Engineering', members: [{ value: memberB.id }] },
      headers,
    });
    const retrieved = await api.getSCIMGroup({ params: { groupId: created.id }, headers });
    const row = await groupRow(created.id);

    expect(replaced.id).toBe(created.id);
    expect(replaced).not.toHaveProperty('externalId');
    expect(row).toMatchObject({
      id: created.id,
      connectionId: 'workforce',
      displayName: 'Product Engineering',
    });
    expect(row?.['externalId']).toBeNull();
    expect(await memberIds(created.id)).toEqual([memberB.id]);
    expect(retrieved).toEqual(replaced);
    expect(await persisted.scimGrants()).toEqual([]);
  });

  it('deletes a Group without deleting its provisioned User or policy state', async () => {
    const { api, createUser, context } = await createGroupsInstance();
    const headers = bearer('workforce');
    const createdUser = await createUser('ada@example.com');
    const userLink = (await persisted.scimUsers()).find((row) => row.id === createdUser.id);
    if (!userLink) throw new Error('Expected a SCIM User link');
    const createdGroup = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering', members: [{ value: createdUser.id }] },
      headers,
    });
    const grantsBefore = await persisted.scimGrants();

    await api.deleteSCIMGroup({ params: { groupId: createdGroup.id }, headers });

    expect(await groupRow(createdGroup.id)).toBeUndefined();
    expect(await memberIds(createdGroup.id)).toEqual([]);
    expect(await persisted.scimUsers()).toContainEqual(
      expect.objectContaining({ id: createdUser.id, userId: userLink.userId }),
    );
    expect(await context.internalAdapter.findUserById(userLink.userId)).not.toBeNull();
    await expect(api.getSCIMGroup({ params: { groupId: createdGroup.id }, headers })).rejects.toThrowError(
      expect.objectContaining({
        message: 'SCIM Group not found',
        body: {
          detail: 'SCIM Group not found',
          schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
          status: '404',
        },
      }),
    );
    expect(await persisted.scimGrants()).toEqual(grantsBefore);
  });

  it('enforces connection-scoped, case-insensitive Group displayName uniqueness', async () => {
    const { api } = await createGroupsInstance();
    const headers = bearer('workforce');
    await api.createSCIMGroup({ body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering' }, headers });
    const platform = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Platform' },
      headers,
    });
    const uniqueness = { body: expect.objectContaining({ status: '409', scimType: 'uniqueness' }) };

    await expect(
      api.createSCIMGroup({ body: { schemas: [GROUP_SCHEMA], displayName: 'engineering' }, headers }),
    ).rejects.toMatchObject(uniqueness);
    await expect(
      api.patchSCIMGroup({
        params: { groupId: platform.id },
        body: {
          schemas: [PATCH_SCHEMA],
          Operations: [{ op: 'replace', path: 'displayName', value: 'ENGINEERING' }],
        },
        headers,
      }),
    ).rejects.toMatchObject(uniqueness);
    expect(await groupRow(platform.id)).toMatchObject({ displayName: 'Platform' });
  });

  it('filters, paginates, and projects the connection-owned Group collection', async () => {
    const { api, createUser } = await createGroupsInstance(['workforce-a', 'workforce-b']);
    const headersA = bearer('workforce-a');
    const member = await createUser('ada@example.com', 'workforce-a');
    const engineering = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering', members: [{ value: member.id }] },
      headers: headersA,
    });
    await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Finance', members: [] },
      headers: headersA,
    });
    await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Support', members: [] },
      headers: headersA,
    });
    const otherConnectionEngineering = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering', members: [] },
      headers: bearer('workforce-b'),
    });

    const filtered = await api.listSCIMGroups({
      query: { filter: 'displayName eq "Engineering"' },
      headers: headersA,
    });
    const secondPage = await api.listSCIMGroups({ query: { startIndex: 2, count: 1 }, headers: headersA });
    const withoutMembers = await api.listSCIMGroups({
      query: { filter: 'displayName eq "Engineering"', excludedAttributes: 'members' },
      headers: headersA,
    });
    const expectedSecondPageId = (await persisted.scimGroups())
      .filter((group) => group['connectionId'] === 'workforce-a')
      .map((group) => ({ id: group['id'], orderKey: String(group['orderKey']) }))
      .toSorted((left, right) => left.orderKey.localeCompare(right.orderKey))[1]?.id;

    expect(filtered).toMatchObject({ totalResults: 1, startIndex: 1, itemsPerPage: 1 });
    expect(filtered.Resources.map((group) => group.id)).toEqual([engineering.id]);
    expect(filtered.Resources.map((group) => group.id)).not.toContain(otherConnectionEngineering.id);
    expect(secondPage).toMatchObject({ totalResults: 3, startIndex: 2, itemsPerPage: 1 });
    expect(secondPage.Resources.map((group) => group.id)).toEqual([expectedSecondPageId]);
    expect(await memberIds(engineering.id)).toEqual([member.id]);
    expect(withoutMembers.Resources).toHaveLength(1);
    expect(withoutMembers.Resources[0]).not.toHaveProperty('members');
  });
});
