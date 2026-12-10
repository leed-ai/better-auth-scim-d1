// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-http-contract.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMBearerCredentialOptions } from '../src/configuration.ts';
import { createTestAuth } from './support/auth.ts';
import {
  scimErrorOf,
  scimErrorShape,
  readObject,
  CONTRACT_ENTERPRISE_SCHEMA,
  CONTRACT_MEDIA_TYPE,
  CONTRACT_USER_SCHEMA,
} from './support/contract-http.ts';

const HEADERS = {
  accept: CONTRACT_MEDIA_TYPE,
  authorization: 'Bearer active-scim-token',
  'content-type': CONTRACT_MEDIA_TYPE,
};

async function createSCIMAuth(
  credentials: readonly SCIMBearerCredentialOptions[] = [
    { type: 'bearer', id: 'active-scim-token', token: 'active-scim-token' },
  ],
) {
  const instance = await createTestAuth({ connections: [{ id: 'workforce', credentials }] });
  const usersURL = `${instance.baseURL}/api/auth/scim/v2/Users`;
  const post = async (body: unknown, contentType = CONTRACT_MEDIA_TYPE) =>
    await instance.fetch(usersURL, {
      method: 'POST',
      headers: { ...HEADERS, 'content-type': contentType },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const createUser = async (body: Record<string, unknown>, contentType?: string) =>
    await post({ ...body, schemas: [CONTRACT_USER_SCHEMA] }, contentType);
  return { ...instance, usersURL, post, createUser };
}

describe('SCIM HTTP contract', () => {
  it('returns the created User using the SCIM creation response contract', async () => {
    const { createUser } = await createSCIMAuth();
    const response = await createUser({ userName: 'ada@example.com' });
    expect(response.status).toBe(201);
    expect(response.headers.get('content-type')).toBe(CONTRACT_MEDIA_TYPE);
    const body = await response.json<{ meta: { location: string } }>();
    expect(response.headers.get('location')).toBe(body.meta.location);
    expect(response.headers.get('content-location')).toBe(body.meta.location);
  });

  it('returns a SCIM uniqueness error for a duplicate User', async () => {
    const { createUser } = await createSCIMAuth();
    await createUser({ userName: 'ada@example.com' });
    expect(await scimErrorOf(await createUser({ userName: 'ada@example.com' }))).toMatchObject(
      scimErrorShape(409, 'uniqueness'),
    );
  });

  it('returns invalidValue for a constrained User attribute', async () => {
    const { createUser } = await createSCIMAuth();
    expect(await scimErrorOf(await createUser({ userName: '' }))).toMatchObject(
      scimErrorShape(400, 'invalidValue'),
    );
  });

  it('rejects case-insensitive duplicate email types over HTTP POST', async () => {
    const { createUser } = await createSCIMAuth();
    const response = await createUser({
      userName: 'duplicate-types@example.com',
      emails: [
        { value: 'first@example.com', type: 'Work', primary: true },
        { value: 'second@example.com', type: 'work' },
      ],
    });
    expect(await scimErrorOf(response)).toMatchObject(scimErrorShape(400, 'invalidValue'));
  });

  it('rejects case-insensitive duplicate complex types over HTTP PUT without replacing the User', async () => {
    const { createUser, fetch, usersURL } = await createSCIMAuth();
    const created = await readObject(
      await createUser({ userName: 'replace-types@example.com', displayName: 'Original User' }),
    );
    const resourceURL = `${usersURL}/${encodeURIComponent(String(created['id']))}`;
    const before = await readObject(await fetch(resourceURL, { headers: HEADERS }));
    const response = await fetch(resourceURL, {
      method: 'PUT',
      headers: HEADERS,
      body: JSON.stringify({
        schemas: [CONTRACT_USER_SCHEMA],
        userName: 'replace-types@example.com',
        displayName: 'Rejected Replacement',
        phoneNumbers: [
          { value: '+1-555-0100', type: 'Work' },
          { value: '+1-555-0101', type: 'work' },
        ],
      }),
    });
    expect(await scimErrorOf(response)).toMatchObject(scimErrorShape(400, 'invalidValue'));
    expect(await readObject(await fetch(resourceURL, { headers: HEADERS }))).toEqual(before);
  });

  it('returns invalidSyntax for malformed JSON before endpoint dispatch', async () => {
    const { post } = await createSCIMAuth();
    expect(await scimErrorOf(await post('{"schemas":'))).toMatchObject(scimErrorShape(400, 'invalidSyntax'));
  });

  it('rejects a User resource without its core schema', async () => {
    const { post } = await createSCIMAuth();
    expect(await scimErrorOf(await post({ userName: 'missing-schema@example.com' }))).toMatchObject(
      scimErrorShape(400, 'invalidValue'),
    );
  });

  it('accepts the standard Enterprise User extension schema', async () => {
    const { post } = await createSCIMAuth();
    const response = await post({
      schemas: [CONTRACT_USER_SCHEMA, CONTRACT_ENTERPRISE_SCHEMA],
      userName: 'enterprise@example.com',
      [CONTRACT_ENTERPRISE_SCHEMA]: { employeeNumber: '42' },
    });
    expect(response.status).toBe(201);
    expect(await readObject(response)).toMatchObject({
      schemas: [CONTRACT_USER_SCHEMA, CONTRACT_ENTERPRISE_SCHEMA],
      [CONTRACT_ENTERPRISE_SCHEMA]: { employeeNumber: '42' },
    });
  });

  it('rejects unknown User schema URIs', async () => {
    const { post } = await createSCIMAuth();
    const unsupportedUserSchema = 'urn:example:params:scim:schemas:extension:2.0:User';
    const response = await post({
      schemas: [CONTRACT_USER_SCHEMA, unsupportedUserSchema],
      userName: 'unsupported@example.com',
      [unsupportedUserSchema]: { employeeNumber: '42' },
    });
    expect(await scimErrorOf(response)).toMatchObject(scimErrorShape(400, 'invalidValue'));
  });

  it('rejects Enterprise User data without its schema URI', async () => {
    const { post } = await createSCIMAuth();
    const response = await post({
      schemas: [CONTRACT_USER_SCHEMA],
      userName: 'undeclared-enterprise@example.com',
      [CONTRACT_ENTERPRISE_SCHEMA]: { employeeNumber: '42' },
    });
    expect(await scimErrorOf(response)).toMatchObject(scimErrorShape(400, 'invalidValue'));
  });

  it('rejects duplicate User schema URNs', async () => {
    const { post } = await createSCIMAuth();
    const response = await post({
      schemas: [CONTRACT_USER_SCHEMA, CONTRACT_USER_SCHEMA],
      userName: 'duplicate-schema@example.com',
    });
    expect(await scimErrorOf(response)).toMatchObject(scimErrorShape(400, 'invalidValue'));
  });

  it('returns a SCIM error for an unsupported request media type', async () => {
    const { createUser } = await createSCIMAuth();
    expect(await scimErrorOf(await createUser({ userName: 'ada@example.com' }, 'text/plain'))).toMatchObject(
      scimErrorShape(415),
    );
  });

  it.each([
    ['missing', undefined],
    ['expired', 'Bearer expired-scim-token'],
  ] as const)('returns a challenged SCIM error for %s authentication', async (kind, authorization) => {
    const { fetch, usersURL } = await createSCIMAuth([
      { type: 'bearer', id: 'active-scim-token', token: 'active-scim-token' },
      {
        type: 'bearer',
        id: 'expired-scim-token',
        token: 'expired-scim-token',
        expiresAt: new Date(Date.now() - 60_000),
      },
    ]);
    const headers = new Headers({ accept: CONTRACT_MEDIA_TYPE });
    if (authorization) headers.set('authorization', authorization);
    const response = await fetch(usersURL, { headers });
    expect(await scimErrorOf(response)).toMatchObject(scimErrorShape(401));
    expect([kind, response.headers.get('www-authenticate')]).toEqual([kind, 'Bearer realm="SCIM"']);
  });
});
