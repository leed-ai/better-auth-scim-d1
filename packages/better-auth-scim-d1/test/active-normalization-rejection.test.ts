// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-active-normalization.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMProjectedUserState } from '../src/hook-types.ts';
import {
  createActiveInstance,
  createActiveUser,
  expectSCIMMutationError,
  readPersistentMutationState,
  type SCIMUserResponse,
} from './support/active-normalization.ts';
import { persisted } from './support/persisted.ts';
import { SCIM_PATCH_SCHEMA, SCIM_USER_SCHEMA } from './support/scim-http.ts';

describe('SCIM User active HTTP rejection', () => {
  it('rejects invalid active values across every User mutation shape without persistence', async () => {
    const instance = await createActiveInstance();
    const establishBinding = await instance.send(instance.usersURL);
    expect(establishBinding.status).toBe(200);
    const rejectedCreateBefore = await readPersistentMutationState();
    const rejectedCreate = await instance.send(instance.usersURL, 'POST', {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'invalid-create@example.com',
      active: ' false',
    });
    await expectSCIMMutationError(rejectedCreate, 'invalidValue');
    expect(await readPersistentMutationState()).toEqual(rejectedCreateBefore);

    const created = await createActiveUser(instance, true, 'invalid-mutations@example.com');
    const userURL = `${instance.usersURL}/${encodeURIComponent(created.id)}`;
    const invalidRequests = [
      {
        method: 'PUT',
        body: { schemas: [SCIM_USER_SCHEMA], userName: 'invalid-mutations@example.com', active: 1 },
      },
      {
        method: 'PATCH',
        body: { schemas: [SCIM_PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value: null }] },
      },
      {
        method: 'PATCH',
        body: {
          schemas: [SCIM_PATCH_SCHEMA],
          Operations: [{ op: 'replace', value: { active: { value: false } } }],
        },
      },
    ] as const;
    for (const request of invalidRequests) {
      const before = await readPersistentMutationState();
      const response = await instance.send(userURL, request.method, request.body);
      await expectSCIMMutationError(response, 'invalidValue');
      expect(await readPersistentMutationState()).toEqual(before);
    }
  });

  it('rolls back an earlier normalized active operation when a later PATCH operation fails', async () => {
    const projectedStates: SCIMProjectedUserState[] = [];
    const instance = await createActiveInstance((state) => {
      projectedStates.push({ ...state, sources: [...state.sources], grants: [...state.grants] });
    });
    const created = await createActiveUser(instance, true, 'atomic-active@example.com');
    const persistedUser = (await persisted.scimUsers()).find((user) => user.id === created.id);
    if (!persistedUser) throw new Error('Expected persisted SCIM User');
    await instance.context.internalAdapter.createSession(persistedUser.userId);
    const before = await readPersistentMutationState();
    const projectedBefore = structuredClone(projectedStates);
    const userURL = `${instance.usersURL}/${encodeURIComponent(created.id)}`;
    const resourceBefore = await (await instance.send(userURL)).json<SCIMUserResponse>();

    const response = await instance.send(userURL, 'PATCH', {
      schemas: [SCIM_PATCH_SCHEMA],
      Operations: [
        { op: 'replace', path: 'active', value: 'False' },
        { op: 'replace', path: 'id', value: 'must-not-be-applied' },
      ],
    });
    await expectSCIMMutationError(response, 'mutability');
    expect(await readPersistentMutationState()).toEqual(before);
    expect(before.sessions).toHaveLength(1);
    expect(projectedStates).toEqual(projectedBefore);
    const resourceAfter = await (await instance.send(userURL)).json<SCIMUserResponse>();
    expect(resourceAfter).toEqual(resourceBefore);
    expect(resourceAfter.active).toBe(true);
  });
});
