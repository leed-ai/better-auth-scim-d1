// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMUserValidationInput } from '../src/hook-types.ts';
import {
  authorization,
  createIdentityFixture,
  expectSCIMError,
  PATCH_SCHEMA,
  seedSession,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headers = authorization('connection-a-token');

/** A fixture whose validateUser records every call and refuses display names with a link in them. */
async function createValidatingFixture() {
  const calls: SCIMUserValidationInput[] = [];
  const reconciled: unknown[] = [];
  const instance = await createIdentityFixture({
    identity: {
      validateUser(input) {
        calls.push(input);
        if (input.resource.displayName.includes('://')) {
          return { action: 'reject', detail: 'Names cannot contain links' };
        }
        if (input.resource.displayName === 'Forbidden') {
          return { action: 'reject', status: 403, detail: 'Not here', scimType: 'invalidValue' };
        }
        if (input.resource.displayName === 'Explode') throw new Error('validator down');
        return undefined;
      },
      reconcileUser(state) {
        reconciled.push(state);
      },
    },
  });
  return { ...instance, calls, reconciled };
}

const patch = (path: string, value: unknown) => ({
  schemas: [PATCH_SCHEMA],
  Operations: [{ op: 'replace', path, value }],
});

describe('identity.validateUser', () => {
  it('validates a create before writing anything, and refuses it with a SCIM 400', async () => {
    const { api, calls } = await createValidatingFixture();
    await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ada@example.com', displayName: 'Ada' },
      headers,
    });
    expect(calls).toEqual([
      expect.objectContaining({
        operation: 'create',
        connectionId: 'workforce-a',
        provisioningDomainId: 'workforce-a',
        resource: expect.objectContaining({ userName: 'ada@example.com', displayName: 'Ada', active: true }),
      }),
    ]);
    expect(calls[0]).not.toHaveProperty('previous');
    expect(calls[0]).not.toHaveProperty('scimUserId');
    const body = await expectSCIMError(
      api.createSCIMUser({
        body: { schemas: [USER_SCHEMA], userName: 'link@example.com', displayName: 'https://spam' },
        headers,
      }),
      400,
    );
    expect(body['detail']).toBe('Names cannot contain links');
    expect(await persisted.scimUsers()).toHaveLength(1);
    expect(await persisted.users()).toHaveLength(1);
  });

  it('refuses a PATCH that changes the name, writing nothing and keeping sessions', async () => {
    const { api, calls, reconciled } = await createValidatingFixture();
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'grace@example.com', displayName: 'Grace' },
      headers,
    });
    const before = {
      scimUsers: await persisted.scimUsers(),
      users: await persisted.users(),
      subjects: await persisted.scimSubjects(),
    };
    await seedSession(String(before.users[0]?.['id']));
    const reconciledBefore = reconciled.length;
    await expectSCIMError(
      api.patchSCIMUser({
        params: { userId: created.id },
        body: patch('displayName', 'see https://x'),
        headers,
      }),
      400,
    );
    expect(calls.at(-1)).toMatchObject({
      operation: 'patch',
      scimUserId: created.id,
      userId: before.users[0]?.['id'],
      resource: expect.objectContaining({ displayName: 'see https://x' }),
      previous: expect.objectContaining({ displayName: 'Grace' }),
    });
    expect({
      scimUsers: await persisted.scimUsers(),
      users: await persisted.users(),
      subjects: await persisted.scimSubjects(),
    }).toEqual(before);
    expect(reconciled).toHaveLength(reconciledBefore);
    expect(await persisted.sessions()).toHaveLength(1);
  });

  it('validates PUT as replace and answers the rejection status and scimType', async () => {
    const { api, calls } = await createValidatingFixture();
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'linus@example.com', displayName: 'Linus' },
      headers,
    });
    const body = await expectSCIMError(
      api.replaceSCIMUser({
        params: { userId: created.id },
        body: { schemas: [USER_SCHEMA], userName: 'linus@example.com', displayName: 'Forbidden' },
        headers,
      }),
      403,
      'invalidValue',
    );
    expect(body['detail']).toBe('Not here');
    expect(calls.at(-1)).toMatchObject({ operation: 'replace', previous: { displayName: 'Linus' } });
    await api.replaceSCIMUser({
      params: { userId: created.id },
      body: { schemas: [USER_SCHEMA], userName: 'linus@example.com', displayName: 'Linus T' },
      headers,
    });
    expect((await persisted.scimUsers())[0]?.displayName).toBe('Linus T');
  });

  it('validates a reprovision and skips a PATCH that changes nothing', async () => {
    const { api, calls } = await createValidatingFixture();
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'ken@example.com', externalId: 'ken', displayName: 'Ken' },
      headers,
    });
    await api.patchSCIMUser({ params: { userId: created.id }, body: patch('active', false), headers });
    const count = calls.length;
    await api.patchSCIMUser({ params: { userId: created.id }, body: patch('active', false), headers });
    expect(calls).toHaveLength(count);
    await expectSCIMError(
      api.createSCIMUser({
        body: {
          schemas: [USER_SCHEMA],
          userName: 'ken@example.com',
          externalId: 'ken',
          displayName: 'ftp://ken',
        },
        headers,
      }),
      400,
    );
    expect(calls.at(-1)).toMatchObject({
      operation: 'reprovision',
      scimUserId: created.id,
      previous: { active: false },
      resource: { active: true },
    });
    expect((await persisted.scimUsers())[0]).toMatchObject({ active: false, displayName: 'Ken' });
  });

  it('answers a SCIM 500 and writes nothing when the hook throws', async () => {
    const { api } = await createValidatingFixture();
    const created = await api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'barbara@example.com', displayName: 'Barbara' },
      headers,
    });
    await expectSCIMError(
      api.patchSCIMUser({ params: { userId: created.id }, body: patch('displayName', 'Explode'), headers }),
      500,
    );
    expect((await persisted.scimUsers())[0]?.displayName).toBe('Barbara');
  });

  it('keeps the user active and its sessions when it refuses a deactivation', async () => {
    const instance = await createIdentityFixture({
      identity: {
        validateUser: ({ resource, previous }) =>
          previous?.active === true && !resource.active
            ? { action: 'reject', status: 409, detail: 'The last administrator stays active' }
            : undefined,
      },
    });
    const created = await instance.api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName: 'root@example.com' },
      headers,
    });
    await seedSession(String((await persisted.users())[0]?.['id']), 'root-session');
    await expectSCIMError(
      instance.api.patchSCIMUser({ params: { userId: created.id }, body: patch('active', false), headers }),
      409,
    );
    expect((await persisted.scimUsers())[0]?.active).toBe(true);
    expect((await persisted.sessions()).map((session) => session['id'])).toEqual(['root-session']);
  });

  it('accepts the write when it answers null, as for undefined', async () => {
    const { api } = await createIdentityFixture({ identity: { validateUser: () => null } });
    await api.createSCIMUser({ body: { schemas: [USER_SCHEMA], userName: 'null@example.com' }, headers });
    expect(await persisted.scimUsers()).toHaveLength(1);
  });

  it('answers a SCIM 500 for an answer outside the contract, and writes nothing', async () => {
    let answer: unknown;
    const { api } = await createIdentityFixture({
      identity: {
        // A host programming error: the answers are deliberately outside the declared type.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        validateUser: () => answer as undefined,
      },
    });
    for (const malformed of [
      false,
      { action: 'deny' },
      { action: 'allow' },
      { action: 'reject', detail: 'Teapot', status: 418 },
      { action: 'reject', status: 400 },
    ]) {
      answer = malformed;
      await expectSCIMError(
        api.createSCIMUser({ body: { schemas: [USER_SCHEMA], userName: 'odd@example.com' }, headers }),
        500,
      );
    }
    expect(await persisted.scimUsers()).toEqual([]);
  });
});

describe('identity.resolveUser answers', () => {
  it('answers a SCIM 500 for an answer outside the contract instead of creating', async () => {
    let answer: unknown;
    const { api } = await createIdentityFixture({
      identity: {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        resolveUser: () => answer as { action: 'create' },
      },
    });
    for (const malformed of [
      { action: 'deny' },
      { action: 'link', userId: '', profile: 'manage' },
      { action: 'link', userId: 'someone', profile: 'sometimes' },
      { action: 'reject', detail: 'Unauthorized', status: 401 },
    ]) {
      answer = malformed;
      await expectSCIMError(
        api.createSCIMUser({ body: { schemas: [USER_SCHEMA], userName: 'odd@example.com' }, headers }),
        500,
      );
    }
    expect(await persisted.users()).toEqual([]);
  });
});
