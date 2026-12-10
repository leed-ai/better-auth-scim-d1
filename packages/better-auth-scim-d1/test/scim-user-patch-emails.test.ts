// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-user-patch.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createPatchAPIFixture } from './support/patch-api.ts';

/**
 * @see https://learn.microsoft.com/en-us/entra/identity/app-provisioning/use-scim-to-provision-users-and-groups#update-user-multi-valued-properties
 */
describe('SCIM User PATCH provider compatibility: emails', () => {
  it('applies ordered Entra-style replacements to the canonical and backing Users', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI, getPersistedUser } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'ada.login@example.com',
      name: { formatted: 'Ada Lovelace' },
      emails: [{ value: 'ada.primary@example.com', type: 'work', primary: true }],
      externalId: 'directory-user-1',
    });
    const original = await getPersistedUser(created.id);

    await patchUserByAPI(created.id, [
      { op: 'Replace', path: 'userName', value: 'augusta.login@example.com' },
      { op: 'Replace', path: 'name.formatted', value: 'Augusta Ada King' },
      { op: 'Replace', path: 'emails[type eq "work"].value', value: 'augusta.primary@example.com' },
    ]);

    const retrieved = await getUserByAPI(created.id);
    const stored = await getPersistedUser(created.id);
    expect(retrieved).toMatchObject({
      id: created.id,
      userName: 'augusta.login@example.com',
      name: { formatted: 'Augusta Ada King' },
      displayName: 'Augusta Ada King',
      externalId: 'directory-user-1',
      emails: [{ primary: true, value: 'augusta.primary@example.com' }],
    });
    expect(stored.scimUser).toMatchObject({
      id: created.id,
      connectionId: 'workforce',
      userId: original.scimUser.userId,
      userName: 'augusta.login@example.com',
      primaryEmail: 'augusta.primary@example.com',
      displayName: 'Augusta Ada King',
      externalId: 'directory-user-1',
    });
    expect(stored.user).toMatchObject({
      id: original.user['id'],
      email: 'augusta.primary@example.com',
      name: 'Augusta Ada King',
    });
  });

  it('replaces the value subattribute on every selected email record', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI, getPersistedUser } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'multi-email@example.com',
      emails: [
        { value: 'home@example.com', type: 'home', primary: true },
        { value: 'work@example.com', type: 'work' },
      ],
    });

    await patchUserByAPI(created.id, [{ op: 'replace', path: 'emails.value', value: 'shared@example.com' }]);

    const retrieved = await getUserByAPI(created.id);
    const stored = await getPersistedUser(created.id);
    expect(retrieved.emails).toEqual([
      { value: 'shared@example.com', type: 'home', primary: true },
      { value: 'shared@example.com', type: 'work', primary: false },
    ]);
    expect(stored.scimUser.primaryEmail).toBe('shared@example.com');
    expect(stored.user['email']).toBe('shared@example.com');
  });

  it('creates a missing work email for add and replace and treats a missing filtered removal as a no-op', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI, getPersistedUser } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'typed-email@example.com',
      emails: [{ value: 'home@example.com', type: 'home', primary: true }],
    });
    const workPath = 'emails[type eq "work"].value';

    await patchUserByAPI(created.id, [{ op: 'add', path: workPath, value: 'work@example.com' }]);
    expect((await getUserByAPI(created.id)).emails).toEqual([
      { value: 'home@example.com', type: 'home', primary: true },
      { value: 'work@example.com', type: 'work', primary: false },
    ]);

    await patchUserByAPI(created.id, [{ op: 'remove', path: workPath }]);
    await patchUserByAPI(created.id, [{ op: 'replace', path: workPath, value: 'replacement@example.com' }]);
    expect((await getUserByAPI(created.id)).emails).toEqual([
      { value: 'home@example.com', type: 'home', primary: true },
      { value: 'replacement@example.com', type: 'work', primary: false },
    ]);

    await patchUserByAPI(created.id, [{ op: 'remove', path: workPath }]);
    const updatedAtAfterRemoval = (await getPersistedUser(created.id)).scimUser.updatedAt;
    await patchUserByAPI(created.id, [{ op: 'remove', path: workPath }]);
    expect((await getPersistedUser(created.id)).scimUser.updatedAt).toEqual(updatedAtAfterRemoval);
  });

  it('adds, replaces, and removes a non-work typed email through the filtered path', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'home-email@example.com',
      emails: [{ value: 'work@example.com', type: 'work', primary: true }],
    });
    const homePath = 'emails[type eq "home"].value';

    await patchUserByAPI(created.id, [{ op: 'add', path: homePath, value: 'home@example.com' }]);
    expect((await getUserByAPI(created.id)).emails).toEqual([
      { value: 'work@example.com', type: 'work', primary: true },
      { value: 'home@example.com', type: 'home', primary: false },
    ]);

    await patchUserByAPI(created.id, [{ op: 'replace', path: homePath, value: 'home-updated@example.com' }]);
    expect((await getUserByAPI(created.id)).emails).toEqual([
      { value: 'work@example.com', type: 'work', primary: true },
      { value: 'home-updated@example.com', type: 'home', primary: false },
    ]);

    await patchUserByAPI(created.id, [{ op: 'remove', path: homePath }]);
    expect((await getUserByAPI(created.id)).emails).toEqual([
      { value: 'work@example.com', type: 'work', primary: true },
    ]);
  });

  it('appends email tuples and treats duplicate additions as a no-op', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI, getPersistedUser } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'append-email@example.com',
      emails: [{ value: 'home@example.com', type: 'home', primary: true }],
    });

    await patchUserByAPI(created.id, [
      { op: 'add', path: 'emails', value: [{ value: 'work@example.com', type: 'work' }] },
    ]);
    expect((await getUserByAPI(created.id)).emails).toEqual([
      { value: 'home@example.com', type: 'home', primary: true },
      { value: 'work@example.com', type: 'work', primary: false },
    ]);
    expect((await getPersistedUser(created.id)).user['email']).toBe('home@example.com');

    const updatedAtAfterAppend = (await getPersistedUser(created.id)).scimUser.updatedAt;
    await patchUserByAPI(created.id, [
      {
        op: 'add',
        value: {
          emails: [
            { value: 'WORK@example.com', type: 'WORK' },
            { value: 'work@example.com', type: 'work' },
          ],
        },
      },
    ]);
    expect((await getPersistedUser(created.id)).scimUser.updatedAt).toEqual(updatedAtAfterAppend);
  });

  it('makes a newly appended explicit primary email authoritative', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI, getPersistedUser } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'new-primary@example.com',
      emails: [{ value: 'old-primary@example.com', type: 'home', primary: true }],
    });

    await patchUserByAPI(created.id, [
      {
        op: 'add',
        path: 'emails',
        value: [{ value: 'new-primary@example.com', type: 'work', primary: true }],
      },
    ]);

    expect((await getUserByAPI(created.id)).emails).toEqual([
      { value: 'old-primary@example.com', type: 'home', primary: false },
      { value: 'new-primary@example.com', type: 'work', primary: true },
    ]);
    expect((await getPersistedUser(created.id)).user['email']).toBe('new-primary@example.com');
  });
});
