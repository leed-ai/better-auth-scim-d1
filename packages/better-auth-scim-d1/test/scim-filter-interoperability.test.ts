// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-filter-interoperability.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth } from './support/auth.ts';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';

async function createFilterFixture() {
  const instance = await createTestAuth({
    connections: [
      { id: 'workforce', credentials: [{ type: 'bearer', id: 'test-scim-token', token: 'test-scim-token' }] },
      {
        id: 'partner-workforce',
        credentials: [{ type: 'bearer', id: 'partner-scim-token', token: 'partner-scim-token' }],
      },
    ],
  });
  const headers = { authorization: 'Bearer test-scim-token' };
  const ada = await instance.api.createSCIMUser({
    body: {
      schemas: [USER_SCHEMA],
      userName: 'ada.login@example.com',
      externalId: 'entra-ada',
      emails: [
        { value: 'ada.home@example.com', type: 'home', primary: true },
        { value: 'ada.work@example.com', type: 'other' },
        { value: 'ada.alias@example.com', type: 'work' },
      ],
    },
    headers,
  });
  const grace = await instance.api.createSCIMUser({
    body: {
      schemas: [USER_SCHEMA],
      userName: 'grace.login@example.com',
      externalId: 'entra-grace',
      emails: [{ value: 'grace.work@example.com', type: 'work', primary: true }],
    },
    headers,
  });
  const listUsers = async (filter: string, token = 'test-scim-token') => {
    const url = new URL(`${instance.baseURL}/api/auth/scim/v2/Users`);
    url.searchParams.set('filter', filter);
    const response = await instance.fetch(url, {
      headers: { accept: 'application/scim+json', authorization: `Bearer ${token}` },
    });
    const body: unknown = await response.json();
    return { status: response.status, body };
  };
  return { ada, grace, listUsers };
}

describe('SCIM provider filter interoperability', () => {
  it('evaluates every equality expression in a logical and filter', async () => {
    const { ada, listUsers } = await createFilterFixture();
    expect(
      await listUsers('userName eq "ada.login@example.com" and externalId eq "entra-ada"'),
    ).toMatchObject({
      status: 200,
      body: { totalResults: 1, Resources: [{ id: ada.id }] },
    });
    expect(
      await listUsers('userName eq "ada.login@example.com" and externalId eq "entra-grace"'),
    ).toMatchObject({
      status: 200,
      body: { totalResults: 0, Resources: [] },
    });
  });

  it('accepts a core-schema-qualified User attribute', async () => {
    const { grace, listUsers } = await createFilterFixture();
    expect(
      await listUsers('urn:ietf:params:scim:schemas:core:2.0:User:userName eq "grace.login@example.com"'),
    ).toMatchObject({ status: 200, body: { totalResults: 1, Resources: [{ id: grace.id }] } });
  });

  it('accepts Entra emails[type eq "work"].value equality', async () => {
    const { ada, listUsers } = await createFilterFixture();
    expect(await listUsers('emails[type eq "work"].value eq "ada.alias@example.com"')).toMatchObject({
      status: 200,
      body: { totalResults: 1, Resources: [{ id: ada.id }] },
    });
    expect(await listUsers('emails[type eq "work"].value eq "ada.work@example.com"')).toMatchObject({
      status: 200,
      body: { totalResults: 0 },
    });
  });

  it('scopes every filter to the authenticated connection', async () => {
    const { listUsers } = await createFilterFixture();
    expect(await listUsers('userName eq "ada.login@example.com"', 'partner-scim-token')).toMatchObject({
      status: 200,
      body: { totalResults: 0, Resources: [] },
    });
  });

  it('answers unsupported operators and malformed values as invalidFilter', async () => {
    const { listUsers } = await createFilterFixture();
    expect(await listUsers('userName gt "ada"')).toMatchObject({
      status: 400,
      body: { scimType: 'invalidFilter' },
    });
    expect(await listUsers('userName eq ada')).toMatchObject({
      status: 400,
      body: { scimType: 'invalidFilter' },
    });
  });
});
