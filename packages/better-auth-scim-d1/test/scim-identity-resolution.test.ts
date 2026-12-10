// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-identity-resolution.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, expectTypeOf, it } from 'vite-plus/test';

import type { SCIMIdentity } from '../src/hook-types.ts';
import type { SCIMCanonicalUser } from '../src/user-resource-types.ts';
import { testDatabase } from './support/database.ts';
import {
  authorization,
  CONNECTION_A,
  CONNECTION_B,
  createIdentityFixture,
  expectSCIMError,
  PATCH_SCHEMA,
  preserveExistingUser,
  seedBetterAuthUser,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headersA = authorization('connection-a-token');
const headersB = authorization('connection-b-token');

function replaceProfile(displayName: string, email: string) {
  return {
    schemas: [PATCH_SCHEMA],
    Operations: [{ op: 'replace', value: { displayName, emails: [{ value: email, primary: true }] } }],
  };
}

describe('SCIM explicit identity resolution', () => {
  it('exposes the canonical User invariants to identity resolvers', () => {
    type ResolveUser = NonNullable<SCIMIdentity['resolveUser']>;
    type CanonicalUser = Parameters<ResolveUser>[0]['resource'];
    expectTypeOf<CanonicalUser>().toEqualTypeOf<SCIMCanonicalUser>();
    expectTypeOf<CanonicalUser['name']['formatted']>().toEqualTypeOf<string>();
    expectTypeOf<CanonicalUser['emails'][number]['primary']>().toEqualTypeOf<boolean>();
  });

  it('defaults to creating a new Better Auth User when no resolver is configured', async () => {
    const { api } = await createIdentityFixture();
    const resource = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'created@example.com' },
      headers: headersA,
    });
    await api.patchSCIMUser({
      params: { userId: resource.id },
      body: replaceProfile('Updated Directory Name', 'updated-directory@example.com'),
      headers: headersA,
    });
    const users = await persisted.users();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      name: 'Updated Directory Name',
      email: 'updated-directory@example.com',
    });
    expect(await persisted.scimUsers()).toContainEqual(
      expect.objectContaining({ id: resource.id, userId: users[0]?.['id'] }),
    );
  });

  it('links with preserved profile authority without creating or overwriting identity records', async () => {
    const { api } = await createIdentityFixture({ identity: preserveExistingUser('existing-user') });
    const target = await seedBetterAuthUser();
    const resource = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'directory-ada',
        displayName: 'Directory Managed Name',
        emails: [{ value: 'directory-managed@example.com', primary: true }],
      },
      headers: headersA,
    });
    await api.patchSCIMUser({
      params: { userId: resource.id },
      body: replaceProfile('Updated Directory Name', 'updated-directory@example.com'),
      headers: headersA,
    });
    const users = await persisted.users();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ name: target.name, email: target.email });
    expect(await persisted.scimUsers()).toContainEqual(
      expect.objectContaining({
        id: resource.id,
        userId: target.id,
        displayName: 'Updated Directory Name',
        primaryEmail: 'updated-directory@example.com',
      }),
    );
  });

  it('revokes email verification whenever a managing source changes the backing email', async () => {
    const { api } = await createIdentityFixture({
      identity: { resolveUser: () => ({ action: 'link', userId: 'existing-user', profile: 'manage' }) },
    });
    const target = await seedBetterAuthUser();
    const verify = async () =>
      await testDatabase().prepare('UPDATE "user" SET emailVerified = 1 WHERE id = ?').bind(target.id).run();
    const source = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'managed-directory-user',
        displayName: 'Managed Profile',
        emails: [{ value: 'managed@example.com', primary: true }],
      },
      headers: headersA,
    });
    expect((await persisted.users())[0]).toMatchObject({
      id: target.id,
      name: 'Managed Profile',
      email: 'managed@example.com',
      emailVerified: false,
    });
    expect((await persisted.scimSubjects())[0]).toMatchObject({ profileSourceId: source.id });

    await verify();
    await api.replaceSCIMUser({
      params: { userId: source.id },
      body: {
        schemas: [USER_SCHEMA],
        userName: 'managed-directory-user',
        displayName: 'Replaced Managed Profile',
        emails: [{ value: 'replaced@example.com', primary: true }],
      },
      headers: headersA,
    });
    expect((await persisted.users())[0]).toMatchObject({
      email: 'replaced@example.com',
      emailVerified: false,
    });

    await verify();
    await api.patchSCIMUser({
      params: { userId: source.id },
      body: {
        schemas: [PATCH_SCHEMA],
        Operations: [
          { op: 'replace', path: 'emails', value: [{ value: 'patched@example.com', primary: true }] },
        ],
      },
      headers: headersA,
    });
    expect((await persisted.users())[0]).toMatchObject({
      email: 'patched@example.com',
      emailVerified: false,
    });
  });

  it('rejects a second profile-managing source atomically', async () => {
    const { api } = await createIdentityFixture({
      connections: [CONNECTION_A, CONNECTION_B],
      identity: { resolveUser: () => ({ action: 'link', userId: 'existing-user', profile: 'manage' }) },
    });
    await seedBetterAuthUser();
    const sourceA = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'source-a@example.com', displayName: 'Source A Profile' },
      headers: headersA,
    });
    await expectSCIMError(
      api.createSCIMUser({
        body: { schemas: [USER_SCHEMA], userName: 'source-b@example.com', displayName: 'Source B Profile' },
        headers: headersB,
      }),
      409,
      'uniqueness',
    );
    expect(await persisted.scimUsers()).toEqual([expect.objectContaining({ id: sourceA.id })]);
    expect((await persisted.scimSubjects())[0]).toMatchObject({ profileSourceId: sourceA.id });
    expect((await persisted.users())[0]).toMatchObject({ name: 'Source A Profile' });
    expect(await persisted.guards()).toEqual([]);
  });

  it('allows two connections to link independent sources to one User', async () => {
    const { api } = await createIdentityFixture({
      connections: [CONNECTION_A, CONNECTION_B],
      identity: preserveExistingUser('existing-user'),
    });
    const target = await seedBetterAuthUser();
    const sourceA = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'source-a@example.com' },
      headers: headersA,
    });
    const sourceB = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'source-b@example.com' },
      headers: headersB,
    });
    expect(await persisted.users()).toHaveLength(1);
    expect(await persisted.scimSubjects()).toEqual([expect.objectContaining({ userId: target.id })]);
    expect(await persisted.scimUsers()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: sourceA.id, connectionId: CONNECTION_A.id, userId: target.id }),
        expect.objectContaining({ id: sourceB.id, connectionId: CONNECTION_B.id, userId: target.id }),
      ]),
    );
  });

  it('reprovisions a deleted externalId onto the same Better Auth User', async () => {
    const { api } = await createIdentityFixture();
    const first = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'first-name@example.com',
        externalId: 'stable-directory-user',
      },
      headers: headersA,
    });
    const original = (await persisted.scimUsers()).find((source) => source.id === first.id);
    if (!original) throw new Error('Expected the original SCIM source');
    await api.deleteSCIMUser({ params: { userId: first.id }, headers: headersA });
    expect(await persisted.scimTombstones()).toEqual([
      expect.objectContaining({
        connectionId: CONNECTION_A.id,
        externalId: 'stable-directory-user',
        userId: original.userId,
        profile: 'manage',
      }),
    ]);
    const recreated = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'renamed@example.com', externalId: 'stable-directory-user' },
      headers: headersA,
    });
    expect(await persisted.users()).toHaveLength(1);
    expect((await persisted.scimUsers()).find((source) => source.id === recreated.id)?.userId).toBe(
      original.userId,
    );
    expect(await persisted.scimTombstones()).toEqual([]);
  });
});
