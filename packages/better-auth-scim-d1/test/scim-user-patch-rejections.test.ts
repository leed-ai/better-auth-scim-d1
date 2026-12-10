// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-user-patch.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { BASE_URL } from './support/auth.ts';
import { SCIM_MEDIA_TYPE, SCIM_PATCH_SCHEMA } from './support/patch-fixture.ts';
import { createPatchAPIFixture } from './support/patch-api.ts';
import { persisted } from './support/persisted.ts';

describe('SCIM User PATCH provider compatibility: rejected email changes', () => {
  it('rejects duplicate email types atomically across HTTP PATCH shapes', async () => {
    const fixture = await createPatchAPIFixture();
    const { createUserByAPI, getUserByAPI, getPersistedUser, getIdentityResolutionCount, headers } = fixture;
    const created = await createUserByAPI({
      userName: 'patch-type-collision@example.com',
      emails: [
        { value: 'home@example.com', type: 'home', primary: true },
        { value: 'work@example.com', type: 'work' },
      ],
    });
    const resourceURL = `${BASE_URL}/api/auth/scim/v2/Users/${encodeURIComponent(created.id)}`;
    const resourceBefore = await getUserByAPI(created.id);
    const persistedBefore = await getPersistedUser(created.id);
    const callbackCountBefore = getIdentityResolutionCount();
    const operationSets = [
      [{ op: 'add', path: 'emails', value: [{ value: 'second-work@example.com', type: 'Work' }] }],
      [
        {
          op: 'replace',
          path: 'emails',
          value: [
            { value: 'home@example.com', type: 'home', primary: true },
            { value: 'first-work@example.com', type: 'Work' },
            { value: 'second-work@example.com', type: 'work' },
          ],
        },
      ],
      [{ op: 'add', value: { emails: [{ value: 'pathless-work@example.com', type: 'Work' }] } }],
    ];

    for (const Operations of operationSets) {
      const response = await fixture.fetch(resourceURL, {
        method: 'PATCH',
        headers: { ...headers, accept: SCIM_MEDIA_TYPE, 'content-type': SCIM_MEDIA_TYPE },
        body: JSON.stringify({ schemas: [SCIM_PATCH_SCHEMA], Operations }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ scimType: 'invalidValue' });
      expect(await getUserByAPI(created.id)).toEqual(resourceBefore);
      const persistedAfter = await getPersistedUser(created.id);
      expect(persistedAfter.scimUser.serializedAttributes).toBe(
        persistedBefore.scimUser.serializedAttributes,
      );
      expect(persistedAfter.user).toEqual(persistedBefore.user);
      expect(getIdentityResolutionCount()).toBe(callbackCountBefore);
    }
    expect(await persisted.guards()).toEqual([]);
  });

  it('rejects an email replacement with a duplicate type and value tuple', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI, getPersistedUser } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'duplicate-email@example.com',
      emails: [
        { value: 'home@example.com', type: 'home', primary: true },
        { value: 'work@example.com', type: 'work' },
      ],
    });
    const resourceBefore = await getUserByAPI(created.id);
    const persistedBefore = await getPersistedUser(created.id);

    await expect(
      patchUserByAPI(created.id, [
        {
          op: 'replace',
          path: 'emails',
          value: [
            { value: 'home@example.com', type: 'home', primary: true },
            { value: 'duplicate@example.com' },
            { value: 'duplicate@example.com' },
          ],
        },
      ]),
    ).rejects.toMatchObject({ statusCode: 400, body: expect.objectContaining({ scimType: 'invalidValue' }) });

    const persistedAfter = await getPersistedUser(created.id);
    expect(await getUserByAPI(created.id)).toEqual(resourceBefore);
    expect(persistedAfter.scimUser.serializedAttributes).toBe(persistedBefore.scimUser.serializedAttributes);
    expect(persistedAfter.user['email']).toBe(persistedBefore.user['email']);
  });

  it('rejects emails.value replacements that collapse distinct email tuples', async () => {
    const { createUserByAPI, patchUserByAPI, getUserByAPI } = await createPatchAPIFixture();
    const created = await createUserByAPI({
      userName: 'tuple-collision@example.com',
      emails: [{ value: 'primary-work@example.com', primary: true }, { value: 'secondary-work@example.com' }],
    });
    const resourceBefore = await getUserByAPI(created.id);

    await expect(
      patchUserByAPI(created.id, [{ op: 'replace', path: 'emails.value', value: 'collision@example.com' }]),
    ).rejects.toMatchObject({ statusCode: 400, body: expect.objectContaining({ scimType: 'invalidValue' }) });
    await expect(getUserByAPI(created.id)).resolves.toEqual(resourceBefore);
  });
});
