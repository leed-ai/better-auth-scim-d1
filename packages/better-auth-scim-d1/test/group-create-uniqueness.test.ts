// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-create-uniqueness.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  createGroupRaceFixture,
  GROUP_SCHEMA,
  groupRaceHeaders as headers,
  PATCH_SCHEMA,
} from './support/group-race.ts';
import { expectSCIMError } from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const renameTo = (displayName: string) => ({
  schemas: [PATCH_SCHEMA],
  Operations: [{ op: 'replace', path: 'displayName', value: displayName }],
});

describe('SCIM Group uniqueness races', () => {
  it('normalizes a concurrent Group displayName commit to SCIM uniqueness', async () => {
    const { race, createGroup } = await createGroupRaceFixture();
    race.arm(async () => await createGroup('Engineering', []));
    await expectSCIMError(createGroup('Engineering'), 409, 'uniqueness');
    const groups = await persisted.scimGroups();
    expect(groups).toHaveLength(1);
    expect(await persisted.scimGroupMembers()).toEqual([]);
    expect(await persisted.guards()).toEqual([]);
  });

  it('normalizes a concurrent displayName commit during Group replacement', async () => {
    const { api, race, member, createGroup } = await createGroupRaceFixture();
    const created = await createGroup('Engineering');
    race.arm(async () => await createGroup('Finance', []));
    await expectSCIMError(
      api.replaceSCIMGroup({
        params: { groupId: created.id },
        body: { schemas: [GROUP_SCHEMA], displayName: 'Finance', members: [{ value: member.id }] },
        headers,
      }),
      409,
      'uniqueness',
    );
    const stored = (await persisted.scimGroups()).find((group) => group['id'] === created.id);
    expect(stored).toMatchObject({ displayName: 'Engineering' });
  });

  it('normalizes a concurrent displayName commit during Group PATCH', async () => {
    const { api, race, createGroup } = await createGroupRaceFixture();
    const created = await createGroup('Engineering');
    const renamed = { params: { groupId: created.id }, body: renameTo('Finance'), headers };
    race.arm(async () => await createGroup('Finance', []));
    await expectSCIMError(api.patchSCIMGroup(renamed), 409, 'uniqueness');
    expect(await persisted.guards()).toEqual([]);
  });

  it('re-decides a Group PATCH whose read went stale without a uniqueness conflict, and commits', async () => {
    const { api, race, createGroup } = await createGroupRaceFixture();
    const created = await createGroup('Engineering');
    race.arm(
      async () =>
        await api.patchSCIMGroup({
          params: { groupId: created.id },
          body: {
            schemas: [PATCH_SCHEMA],
            Operations: [{ op: 'replace', path: 'externalId', value: 'eng' }],
          },
          headers,
        }),
    );
    const patched = await api.patchSCIMGroup({
      params: { groupId: created.id },
      body: renameTo('Finance'),
      headers,
    });
    expect(patched).toMatchObject({ displayName: 'Finance', externalId: 'eng' });
    expect(race.calls()).toBeGreaterThanOrEqual(3);
  });

  it('re-decides a Group create that lost a stale read to a membership change, and commits', async () => {
    const { api, race, member, createGroup } = await createGroupRaceFixture();
    const other = await createGroup('Other', []);
    race.arm(
      async () =>
        await api.patchSCIMGroup({
          params: { groupId: other.id },
          body: {
            schemas: [PATCH_SCHEMA],
            Operations: [{ op: 'add', path: 'members', value: [{ value: member.id }] }],
          },
          headers,
        }),
    );
    const created = await createGroup('Engineering');
    expect(created.displayName).toBe('Engineering');
    expect(await persisted.scimGroupMembers()).toHaveLength(2);
    expect(await persisted.guards()).toEqual([]);
  });
});
