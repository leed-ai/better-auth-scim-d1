// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-okta-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  OKTA_CRUD_CREATE_USER,
  OKTA_CRUD_USER_NAME,
  OKTA_DEACTIVATE_PATCH,
  OKTA_REACTIVATE_PATCH,
  OKTA_REASSIGNMENT_DUPLICATE,
  OKTA_REASSIGNMENT_FIRST_CREATE,
  OKTA_REASSIGNMENT_RECREATE,
} from './fixtures/okta-crud-test.ts';
import { createOktaInstance } from './support/okta.ts';
import { persisted } from './support/persisted.ts';
import { at } from './support/scim-http.ts';

/**
 * The CRUD suite's net effect on the SCIM server. The suite drives a live Okta org and only reaches
 * the SCIM server through the actions it takes; this is the fixed wire sequence those actions send.
 * @see https://developer.okta.com/standards/SCIM/SCIMFiles/Okta-SCIM-20-CRUD-Test.json
 */
describe('Okta SCIM 2.0 CRUD test net wire sequence', () => {
  it('creates, reads, replaces, deactivates, reactivates, and deactivates a user', async () => {
    const { send, usersURL, filterURL } = await createOktaInstance();

    // 1. POST /Users with Okta's unsolicited password placeholder: accepted, never stored or returned.
    const createResponse = await send(usersURL, { method: 'POST', body: OKTA_CRUD_CREATE_USER });
    expect(createResponse.status).toBe(201);
    const created = await createResponse.json();
    expect(created).not.toHaveProperty('password');
    const id = String(at(created, 'id'));
    expect(JSON.stringify(await persisted.scimUsers())).not.toContain('N3verSt0red!');

    // 2. GET /Users?filter=userName eq "<email>": the existence check.
    const filtered = await (await send(filterURL(`userName eq "${OKTA_CRUD_USER_NAME}"`))).json();
    expect(at(filtered, 'Resources')).toHaveLength(1);
    expect(at(filtered, 'Resources', 0, 'id')).toBe(id);

    // 3. PUT /Users/{id}: Okta reads the resource, changes givenName, and PUTs the whole object back.
    const beforePut = await (await send(`${usersURL}/${id}`)).json();
    const putBody = {
      ...Object(beforePut),
      name: { ...Object(at(beforePut, 'name')), givenName: 'Rileyupdate' },
    };
    const putResponse = await send(`${usersURL}/${id}`, { method: 'PUT', body: putBody });
    expect(putResponse.status).toBe(200);
    expect(at(await putResponse.json(), 'name', 'givenName')).toBe('Rileyupdate');

    // 4. Deactivate with the pathless value shape. Okta accepts 200 or 204; this server answers 200.
    const deactivated = await send(`${usersURL}/${id}`, { method: 'PATCH', body: OKTA_DEACTIVATE_PATCH });
    expect(deactivated.status).toBe(200);
    expect(at(await deactivated.json(), 'active')).toBe(false);

    // 5. Reactivate with the symmetric shape.
    const reactivated = await send(`${usersURL}/${id}`, { method: 'PATCH', body: OKTA_REACTIVATE_PATCH });
    expect(reactivated.status).toBe(200);
    expect(at(await reactivated.json(), 'active')).toBe(true);

    // 6. Okta never sends DELETE; unassigning the integration deactivates again.
    const deactivatedAgain = await send(`${usersURL}/${id}`, {
      method: 'PATCH',
      body: OKTA_DEACTIVATE_PATCH,
    });
    expect(deactivatedAgain.status).toBe(200);
    expect(at(await deactivatedAgain.json(), 'active')).toBe(false);

    const [stored] = await persisted.scimUsers();
    expect(stored).toMatchObject({ id, active: false });
    expect(await persisted.users()).toHaveLength(1);
    expect(await persisted.guards()).toEqual([]);
  });
});

/**
 * @see https://github.com/better-auth/better-auth/issues/11111
 */
describe('Okta SCIM 2.0 reassignment after deactivation', () => {
  it('reprovisions the inactive user when Okta POSTs the same externalId', async () => {
    const { send, usersURL } = await createOktaInstance();
    const createResponse = await send(usersURL, { method: 'POST', body: OKTA_REASSIGNMENT_FIRST_CREATE });
    expect(createResponse.status).toBe(201);
    const id = String(at(await createResponse.json(), 'id'));

    const deactivated = await send(`${usersURL}/${id}`, { method: 'PATCH', body: OKTA_DEACTIVATE_PATCH });
    expect(deactivated.status).toBe(200);

    // The changed userName misses the retained resource, so Okta creates the user again with the same
    // Okta user id as externalId; the inactive User is reprovisioned in place.
    const reprovisioned = await send(usersURL, { method: 'POST', body: OKTA_REASSIGNMENT_RECREATE });
    expect(reprovisioned.status).toBe(201);
    expect(reprovisioned.headers.get('location')).toBe(`${usersURL}/${id}`);
    expect(await reprovisioned.json()).toMatchObject({ id, userName: 'casey.after@atko.com', active: true });

    const duplicate = await send(usersURL, { method: 'POST', body: OKTA_REASSIGNMENT_DUPLICATE });
    expect(duplicate.status).toBe(409);
    expect(await persisted.scimUsers()).toHaveLength(1);
    expect(await persisted.users()).toHaveLength(1);
  });
});
