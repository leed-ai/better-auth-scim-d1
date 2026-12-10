// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-groups-v2.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { testDatabase } from './support/database.ts';
import {
  bearer,
  createGroupsInstance,
  ERROR_SCHEMA,
  GROUP_SCHEMA,
  groupRow,
  memberIds,
  PATCH_SCHEMA,
} from './support/groups.ts';
import { persisted } from './support/persisted.ts';

const stateOf = (row: Record<string, unknown> | undefined) => ({
  displayName: row?.['displayName'],
  revision: row?.['revision'],
  updatedAt: row?.['updatedAt'],
});

describe('SCIM connection-owned Groups', () => {
  it('creates a Group whose membership references a SCIM User resource', async () => {
    const { api, createUser } = await createGroupsInstance();
    const headers = bearer('workforce');
    const createdUser = await createUser('ada@example.com', 'workforce', {
      name: { formatted: 'Ada Lovelace' },
    });
    const userLink = (await persisted.scimUsers()).find((row) => row.id === createdUser.id);
    if (!userLink) throw new Error('Expected a SCIM User link');

    const createdGroup = await api.createSCIMGroup({
      body: {
        schemas: [GROUP_SCHEMA],
        externalId: 'directory-engineering',
        displayName: 'Engineering',
        members: [{ value: createdUser.id }],
      },
      headers,
    });
    const retrievedGroup = await api.getSCIMGroup({ params: { groupId: createdGroup.id }, headers });
    const memberships = (await persisted.scimGroupMembers()).filter(
      (row) => row['groupId'] === createdGroup.id,
    );

    expect(createdGroup.id).not.toBe('directory-engineering');
    expect(await groupRow(createdGroup.id)).toMatchObject({
      id: createdGroup.id,
      connectionId: 'workforce',
      externalId: 'directory-engineering',
      displayName: 'Engineering',
    });
    expect(memberships).toEqual([
      expect.objectContaining({ groupId: createdGroup.id, scimUserId: createdUser.id }),
    ]);
    expect(memberships[0]?.['scimUserId']).not.toBe(userLink.userId);
    expect(memberships[0]).not.toHaveProperty('userId');
    expect(retrievedGroup.members).toEqual([
      expect.objectContaining({
        value: createdUser.id,
        $ref: expect.stringContaining(`/scim/v2/Users/${encodeURIComponent(createdUser.id)}`),
        display: 'Ada Lovelace',
        type: 'User',
      }),
    ]);
    expect(await testDatabase().prepare('SELECT COUNT(*) AS n FROM account').first('n')).toBe(0);
    expect(await persisted.scimGrants()).toEqual([]);
  });

  it('advances Group metadata when User deletion removes membership', async () => {
    const { api, createUser } = await createGroupsInstance();
    const headers = bearer('workforce');
    const user = await createUser('deleted-member@example.com');
    const group = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Deletion metadata', members: [{ value: user.id }] },
      headers,
    });
    const previousRevision = (await groupRow(group.id))?.['revision'];
    if (typeof previousRevision !== 'number') throw new Error('Expected a SCIM Group row');
    await testDatabase()
      .prepare('UPDATE scim_group SET updated_at = ? WHERE id = ?')
      .bind(new Date(0).toISOString(), group.id)
      .run();

    await api.deleteSCIMUser({ params: { userId: user.id }, headers });

    const retrievedGroup = await api.getSCIMGroup({ params: { groupId: group.id }, headers });
    expect(retrievedGroup.members).toEqual([]);
    expect(new Date(retrievedGroup.meta?.lastModified ?? 0).getTime()).toBeGreaterThan(0);
    expect((await groupRow(group.id))?.['revision']).toBe(previousRevision + 1);
  });

  it('lists only Groups owned by the authenticated connection', async () => {
    const { api } = await createGroupsInstance(['workforce-a', 'workforce-b']);
    const connectionAGroup = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering A', members: [] },
      headers: bearer('workforce-a'),
    });
    const connectionBGroup = await api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: 'Engineering B', members: [] },
      headers: bearer('workforce-b'),
    });

    const listed = await api.listSCIMGroups({ headers: bearer('workforce-a') });

    expect(listed).toMatchObject({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
      totalResults: 1,
    });
    expect(listed.Resources.map((group) => group.id)).toEqual([connectionAGroup.id]);
    expect(listed.Resources.map((group) => group.id)).not.toContain(connectionBGroup.id);
  });

  it('rejects a cross-connection Group member add atomically', async () => {
    const { api, createUser, request } = await createGroupsInstance(['workforce-a', 'workforce-b']);
    const connectionAMember = await createUser('member-a@example.com', 'workforce-a');
    const connectionBMember = await createUser('member-b@example.com', 'workforce-b');
    const connectionAGroup = await api.createSCIMGroup({
      body: {
        schemas: [GROUP_SCHEMA],
        displayName: 'Engineering A',
        members: [{ value: connectionAMember.id }],
      },
      headers: bearer('workforce-a'),
    });
    const membershipsBefore = await memberIds(connectionAGroup.id);
    const before = await groupRow(connectionAGroup.id);
    if (!before) throw new Error('Expected connection A Group');

    const response = await request(`/scim/v2/Groups/${encodeURIComponent(connectionAGroup.id)}`, {
      method: 'PATCH',
      headers: { ...bearer('workforce-a'), 'content-type': 'application/scim+json' },
      body: JSON.stringify({
        schemas: [PATCH_SCHEMA],
        Operations: [
          { op: 'replace', path: 'displayName', value: 'Must not persist' },
          { op: 'add', path: 'members', value: [{ value: connectionBMember.id }] },
        ],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      schemas: [ERROR_SCHEMA],
      status: '400',
      scimType: 'invalidValue',
    });
    expect(await memberIds(connectionAGroup.id)).toEqual(membershipsBefore);
    expect(stateOf(await groupRow(connectionAGroup.id))).toEqual(stateOf(before));
    expect(await persisted.guards()).toEqual([]);
  });
});
