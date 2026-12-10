// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-null-attributes.test.ts and scim-attribute-names.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createPatchFixture, SCIM_GROUP_SCHEMA } from './support/patch-fixture.ts';

/**
 * @see https://www.rfc-editor.org/rfc/rfc7643#section-2.5
 * @see https://www.rfc-editor.org/rfc/rfc7644#section-3.5.2.3
 */
const byId = (a: string, b: string) => a.localeCompare(b);

describe('SCIM Group null values', () => {
  it('rejects a null required Group displayName', async () => {
    const { send } = await createPatchFixture();
    const { status } = await send('POST', '/Groups', { schemas: [SCIM_GROUP_SCHEMA], displayName: null });
    expect(status).toBe(400);
  });

  it('treats null Group attributes as unassigned', async () => {
    const { createUser, send } = await createPatchFixture();
    const user = await createUser({ userName: 'member@example.com' });
    const created = await send('POST', '/Groups', {
      schemas: [SCIM_GROUP_SCHEMA],
      displayName: 'Engineering',
      externalId: null,
      members: [{ value: user.id, display: null }],
    });
    expect(created.status).toBe(201);
    expect(created.resource).not.toHaveProperty('externalId');
    expect(created.resource.members?.map((member) => member.value)).toEqual([user.id]);
    const replaced = await send('PUT', `/Groups/${created.resource.id}`, {
      schemas: [SCIM_GROUP_SCHEMA],
      displayName: 'Engineering',
      members: null,
    });
    expect(replaced.status).toBe(200);
    expect(replaced.resource.members ?? []).toEqual([]);
  });

  it('clears Group attributes a PATCH sets to null', async () => {
    const { createUser, patch, send } = await createPatchFixture();
    const user = await createUser({ userName: 'member@example.com' });
    const group = await send('POST', '/Groups', {
      schemas: [SCIM_GROUP_SCHEMA],
      displayName: 'Engineering',
      externalId: 'eng',
      members: [{ value: user.id }],
    });
    expect(group.status).toBe(201);
    const { status, resource } = await patch(`/Groups/${group.resource.id}`, [
      { op: 'Replace', value: { externalId: null } },
      { op: 'Replace', path: 'members', value: null },
    ]);
    expect(status).toBe(200);
    expect(resource).not.toHaveProperty('externalId');
    expect(resource.members ?? []).toEqual([]);
    const rejected = await patch(`/Groups/${group.resource.id}`, [
      { op: 'Replace', path: 'displayName', value: null },
    ]);
    expect(rejected.status).toBe(400);
  });

  it('ignores null read-only attributes in a pathless Group PATCH', async () => {
    const { patch, send } = await createPatchFixture();
    const group = await send('POST', '/Groups', { schemas: [SCIM_GROUP_SCHEMA], displayName: 'Engineering' });
    expect(group.status).toBe(201);
    const { status, resource } = await patch(`/Groups/${group.resource.id}`, [
      { op: 'Replace', value: { schemas: null, meta: null, displayName: 'Platform' } },
    ]);
    expect(status).toBe(200);
    expect(resource.displayName).toBe('Platform');
  });
});

describe('SCIM Group attribute names', () => {
  it('applies Group attributes and members sent with different letter case', async () => {
    const { createUser, patch, send } = await createPatchFixture();
    const first = await createUser({ userName: 'first@example.com' });
    const second = await createUser({ userName: 'second@example.com' });
    const group = await send('POST', '/Groups', {
      schemas: [SCIM_GROUP_SCHEMA],
      DisplayName: 'Engineering',
      Members: [{ Value: first.id, Type: 'User' }],
    });
    expect(group.status).toBe(201);
    expect(group.resource.displayName).toBe('Engineering');
    expect(group.resource.members?.map((member) => member.value)).toEqual([first.id]);
    const { status, resource } = await patch(`/Groups/${group.resource.id}`, [
      { op: 'Add', path: 'members', value: [{ Value: second.id }] },
    ]);
    expect(status).toBe(200);
    expect(resource.members?.map((member) => member.value).toSorted(byId)).toEqual(
      [first.id, second.id].toSorted(byId),
    );
  });
});
