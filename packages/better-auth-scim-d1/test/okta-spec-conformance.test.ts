// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-okta-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { beforeAll, describe, expect, it } from 'vite-plus/test';

import {
  OKTA_CREATE_USER,
  OKTA_RANDOM_FAMILY_NAME,
  OKTA_RANDOM_GIVEN_NAME,
  OKTA_RANDOM_USERNAME,
  OKTA_RANDOM_USERNAME_CAPS,
  OKTA_RECREATE_USER,
  OKTA_SEED_USER,
} from './fixtures/okta-spec-test.ts';
import { createOktaInstance, OKTA_TOKEN, oktaHeaders } from './support/okta.ts';
import { at, SCIM_ERROR_SCHEMA, SCIM_USER_SCHEMA } from './support/scim-http.ts';

const SCIM_LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';

/** Okta's R6 and R8 send `application/json` and accept SCIM JSON with a charset. */
const OKTA_CREATE_HEADERS = {
  'content-type': 'application/json',
  authorization: `Bearer ${OKTA_TOKEN}`,
  accept: 'application/scim+json; charset=utf-8',
};

function expectUserShape(resource: unknown): void {
  expect(at(resource, 'id')).toBeTruthy();
  expect(at(resource, 'name', 'familyName')).toBeTruthy();
  expect(at(resource, 'name', 'givenName')).toBeTruthy();
  expect(at(resource, 'userName')).toBeTruthy();
  expect(at(resource, 'active')).toBe(true);
  expect(at(resource, 'emails', 0, 'value')).toBeTruthy();
}

/**
 * Okta's own SCIM 2.0 SPEC test, step for step. The suite is distributed from
 * `https://developer.okta.com/docs/guides/scim-provisioning-integration-test/main/`.
 * @see https://developer.okta.com/standards/SCIM/SCIMFiles/Okta-SCIM-20-SPEC-Test.json
 */
describe('Okta SCIM 2.0 SPEC test', () => {
  let okta: Awaited<ReturnType<typeof createOktaInstance>>;
  let seededUserId: string;
  let idUserOne: string;

  beforeAll(async () => {
    okta = await createOktaInstance();
    const seeded = await okta.send(okta.usersURL, { method: 'POST', body: OKTA_SEED_USER });
    if (seeded.status !== 201) throw new Error(`Seeding the User answered ${seeded.status}`);
    seededUserId = String(at(await seeded.json(), 'id'));
  });

  it('R1 — Required Test: Test Users endpoint', async () => {
    const response = await okta.send(`${okta.usersURL}?count=1&startIndex=1`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(at(body, 'schemas')).toContain(SCIM_LIST_SCHEMA);
    expect(typeof at(body, 'itemsPerPage')).toBe('number');
    expect(typeof at(body, 'startIndex')).toBe('number');
    expect(typeof at(body, 'totalResults')).toBe('number');
    expect(at(body, 'Resources', 0)).toBeDefined();
    expectUserShape(at(body, 'Resources', 0));
  });

  it('R2 — Required Test: Get Users/{id}', async () => {
    const response = await okta.send(`${okta.usersURL}/${seededUserId}`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(at(body, 'id')).toBe(seededUserId);
    expectUserShape(body);
  });

  it('R3 — Required Test: Test invalid User by username', async () => {
    const response = await okta.send(okta.filterURL('userName eq "nonexistent-user@example.invalid"'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(at(body, 'schemas')).toContain(SCIM_LIST_SCHEMA);
    expect(at(body, 'totalResults')).toBe(0);
  });

  it('R4 — Required Test: Test invalid User by ID', async () => {
    const response = await okta.send(`${okta.usersURL}/00000000000000000000`);
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(at(body, 'detail')).toBeTruthy();
    expect(at(body, 'schemas')).toContain(SCIM_ERROR_SCHEMA);
  });

  it("R5 — Required Test: Make sure random user doesn't exist", async () => {
    const response = await okta.send(okta.filterURL(`userName eq "${OKTA_RANDOM_USERNAME}"`));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(at(body, 'totalResults')).toBe(0);
    expect(at(body, 'schemas')).toContain(SCIM_LIST_SCHEMA);
  });

  it('R6 — Required Test: Create Okta user with realistic values', async () => {
    const response = await okta.send(okta.usersURL, {
      method: 'POST',
      headers: OKTA_CREATE_HEADERS,
      body: OKTA_CREATE_USER,
    });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(at(body, 'active')).toBe(true);
    expect(at(body, 'id')).toBeTruthy();
    expect(at(body, 'name', 'familyName')).toBe(OKTA_RANDOM_FAMILY_NAME);
    expect(at(body, 'name', 'givenName')).toBe(OKTA_RANDOM_GIVEN_NAME);
    expect(at(body, 'schemas')).toContain(SCIM_USER_SCHEMA);
    expect(at(body, 'userName')).toBe(OKTA_RANDOM_USERNAME);
    idUserOne = String(at(body, 'id'));
  });

  it('R7 — Required Test: Verify that user was created', async () => {
    const response = await okta.send(`${okta.usersURL}/${idUserOne}`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(at(body, 'userName')).toBe(OKTA_RANDOM_USERNAME);
    expect(at(body, 'name', 'familyName')).toBe(OKTA_RANDOM_FAMILY_NAME);
    expect(at(body, 'name', 'givenName')).toBe(OKTA_RANDOM_GIVEN_NAME);
  });

  it('R8 — Required Test: Expect failure when recreating user with same values', async () => {
    const response = await okta.send(okta.usersURL, {
      method: 'POST',
      headers: OKTA_CREATE_HEADERS,
      body: OKTA_RECREATE_USER,
    });
    expect(response.status).toBe(409);
  });

  it('R9 — Required Test: Username Case Sensitivity Check', async () => {
    // Okta only requires 200 here. userName is not case-exact, so the differently cased query
    // resolves to the same User.
    const response = await okta.send(okta.filterURL(`userName eq "${OKTA_RANDOM_USERNAME_CAPS}"`));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(at(body, 'totalResults')).toBe(1);
    expect(at(body, 'Resources', 0, 'userName')).toBe(OKTA_RANDOM_USERNAME);
  });

  it('R10 — Optional Test: Verify Groups endpoint', async () => {
    const response = await okta.send(`${okta.baseURL}/api/auth/scim/v2/Groups`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Array.isArray(at(body, 'Resources'))).toBe(true);
    expect(at(body, 'Resources')).toHaveLength(Number(at(body, 'totalResults')));
  });

  it('R11 — Required Test: Check status 401', async () => {
    const response = await okta.send(okta.filterURL(`userName eq "${OKTA_RANDOM_USERNAME_CAPS}"`), {
      headers: oktaHeaders('non-token'),
    });
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(at(body, 'detail')).toBeTruthy();
    expect(at(body, 'status')).toBe('401');
    expect(at(body, 'schemas')).toContain(SCIM_ERROR_SCHEMA);
  });

  it('R12 — Required Test: Check status 404', async () => {
    const response = await okta.send(`${okta.usersURL}/00919288221112222`);
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(at(body, 'detail')).toBeTruthy();
    expect(at(body, 'status')).toBe('404');
    expect(at(body, 'schemas')).toContain(SCIM_ERROR_SCHEMA);
  });

  // The SPEC file lists Basic Auth among client auth methods, but this server supports only a bearer
  // token (ServiceProviderConfig's single `oauthbearertoken` scheme).
  // @see https://developer.okta.com/docs/api/openapi/okta-scim/guides/scim-20/
  it('rejects HTTP Basic credentials (Basic Auth is not a supported scheme)', async () => {
    const response = await okta.send(okta.usersURL, {
      headers: oktaHeaders(`Basic ${btoa('okta:okta-conformance-token')}`),
    });
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(at(body, 'status')).toBe('401');
    expect(at(body, 'schemas')).toContain(SCIM_ERROR_SCHEMA);
  });

  it('advertises the bearer token scheme Okta authenticates with', async () => {
    const response = await okta.send(`${okta.baseURL}/api/auth/scim/v2/ServiceProviderConfig`);
    expect(response.status).toBe(200);
    expect(at(await response.json(), 'authenticationSchemes', 0, 'type')).toBe('oauthbearertoken');
  });
});
