// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMIdentityState, SCIMProjectedUserState } from '../src/hook-types.ts';
import type { TestSCIMOptions } from './support/auth.ts';
import {
  authorization,
  createIdentityFixture,
  PATCH_SCHEMA,
  seedSession,
  USER_SCHEMA,
} from './support/identity.ts';
import { persisted } from './support/persisted.ts';

const headers = authorization('connection-a-token');
const patch = (path: string, value: unknown) => ({
  schemas: [PATCH_SCHEMA],
  Operations: [{ op: 'replace', path, value }],
});
const sessionIds = async () =>
  (await persisted.sessions()).map((session) => String(session['id'])).toSorted((a, b) => a.localeCompare(b));

/** A fixture recording the deactivated flag each reconcile hook saw, per request. */
async function createSessionFixture(scim: Partial<TestSCIMOptions> = {}) {
  const identities: SCIMIdentityState[] = [];
  const projections: SCIMProjectedUserState[] = [];
  const instance = await createIdentityFixture({
    ...scim,
    identity: {
      reconcileUser(state) {
        identities.push(state);
      },
      ...scim.identity,
    },
    projection: {
      reconcileUser(state, context) {
        projections.push(state);
        // A host that will not suspend this person keeps their sessions.
        if (state.deactivated && state.profile?.displayName === 'Last Admin') context.keepSessions();
      },
    },
  });
  const create = async (userName: string, displayName = 'Someone') => {
    const created = await instance.api.createSCIMUser({
      body: { schemas: [USER_SCHEMA], userName, displayName },
      headers,
    });
    const userId = (await persisted.scimUsers()).find((user) => user.id === created.id)?.userId ?? '';
    return { scimUserId: created.id, userId };
  };
  const send = async (scimUserId: string, path: string, value: unknown) =>
    await instance.api.patchSCIMUser({ params: { userId: scimUserId }, body: patch(path, value), headers });
  return { ...instance, identities, projections, create, send };
}

describe('session revocation', () => {
  it('deletes sessions only on the request that deactivates the user', async () => {
    const { create, send, identities, projections } = await createSessionFixture();
    const { scimUserId, userId } = await create('ada@example.com');
    expect(identities.at(-1)?.deactivated).toBe(false);
    await seedSession(userId, 'before-deactivation');
    await send(scimUserId, 'active', false);
    expect(identities.at(-1)).toMatchObject({ active: false, deactivated: true });
    expect(projections.at(-1)).toMatchObject({ active: false, deactivated: true });
    expect(await sessionIds()).toEqual([]);

    await seedSession(userId, 'after-deactivation');
    await send(scimUserId, 'displayName', 'Ada L');
    expect(identities.at(-1)).toMatchObject({ active: false, deactivated: false });
    expect(projections.at(-1)).toMatchObject({ active: false, deactivated: false });
    expect(await sessionIds()).toEqual(['after-deactivation']);
  });

  it('keeps sessions when an already inactive SCIM User is deleted, ends them when an active one is', async () => {
    const { api, create, send } = await createSessionFixture();
    const inactive = await create('grace@example.com');
    await send(inactive.scimUserId, 'active', false);
    await seedSession(inactive.userId, 'grace-session');
    await api.deleteSCIMUser({ params: { userId: inactive.scimUserId }, headers });
    expect(await sessionIds()).toEqual(['grace-session']);

    const active = await create('linus@example.com');
    await seedSession(active.userId, 'linus-session');
    await api.deleteSCIMUser({ params: { userId: active.scimUserId }, headers });
    expect(await sessionIds()).toEqual(['grace-session']);
  });

  it('leaves every session to the host with identity.revokeSessions: false', async () => {
    const { api, create, send, identities } = await createSessionFixture({
      identity: { revokeSessions: false },
    });
    const deactivated = await create('ken@example.com');
    const deleted = await create('barbara@example.com');
    const retired = await create('edsger@example.com');
    await seedSession(deactivated.userId, 'ken-session');
    await seedSession(deleted.userId, 'barbara-session');
    await seedSession(retired.userId, 'edsger-session');
    await send(deactivated.scimUserId, 'active', false);
    expect(identities.at(-1)).toMatchObject({ userId: deactivated.userId, deactivated: true });
    await api.deleteSCIMUser({ params: { userId: deleted.scimUserId }, headers });
    const seen = identities.length;
    await api.decommissionSCIMConnection({ body: { connectionId: 'workforce-a' } });
    // The decommission reconciles Ken (already inactive) and Edsger (deactivated by it), in user id order.
    expect(identities.slice(seen).find((state) => state.userId === retired.userId)).toMatchObject({
      deactivated: true,
    });
    expect(identities.slice(seen).find((state) => state.userId === deactivated.userId)).toMatchObject({
      deactivated: false,
    });
    expect(await sessionIds()).toEqual(['barbara-session', 'edsger-session', 'ken-session']);
  });

  it('ends sessions on decommission only for users it deactivates', async () => {
    const { api, create, send } = await createSessionFixture();
    const active = await create('alan@example.com');
    const inactive = await create('kurt@example.com');
    await send(inactive.scimUserId, 'active', false);
    await seedSession(active.userId, 'alan-session');
    await seedSession(inactive.userId, 'kurt-session');
    await api.decommissionSCIMConnection({ body: { connectionId: 'workforce-a' } });
    expect(await sessionIds()).toEqual(['kurt-session']);
  });

  it('keeps sessions when a reconcile hook refuses the deactivation', async () => {
    const { create, send } = await createSessionFixture();
    const admin = await create('root@example.com', 'Last Admin');
    await seedSession(admin.userId, 'admin-session');
    await send(admin.scimUserId, 'active', false);
    expect(await sessionIds()).toEqual(['admin-session']);
    expect((await persisted.scimUsers())[0]?.active).toBe(false);
  });

  it('lets identity.reconcileUser keep sessions too', async () => {
    const { create, send } = await createSessionFixture({
      identity: {
        reconcileUser(_state, context) {
          context.keepSessions();
        },
      },
    });
    const user = await create('margaret@example.com');
    await seedSession(user.userId, 'margaret-session');
    await send(user.scimUserId, 'active', false);
    expect(await sessionIds()).toEqual(['margaret-session']);
  });
});
