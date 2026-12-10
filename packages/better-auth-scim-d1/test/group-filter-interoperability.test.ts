// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-filter-interoperability.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth } from './support/auth.ts';

const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
type Token = 'partner-scim-token' | 'test-scim-token';

const headers = (token: Token) => ({ authorization: `Bearer ${token}` });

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
  const create = async (body: Record<string, unknown>, token: Token = 'test-scim-token') =>
    await instance.api.createSCIMGroup({
      body: { schemas: [GROUP_SCHEMA], displayName: '', ...body },
      headers: headers(token),
    });
  const platformGroup = await create({ displayName: 'MyPlatform BA SCIM - Admins' });
  const partnerPlatformGroup = await create(
    { displayName: 'MyPlatform BA SCIM - Admins' },
    'partner-scim-token',
  );
  const quotedGroupName = 'Research and Development - "Admins"';
  const quotedGroup = await create({
    externalId: 'research-and-development-admins',
    displayName: quotedGroupName,
  });
  async function listGroups(filter: string, token: Token = 'test-scim-token') {
    const url = new URL(`${instance.baseURL}/api/auth/scim/v2/Groups`);
    url.searchParams.set('filter', filter);
    const response = await instance.fetch(url, {
      headers: { accept: 'application/scim+json', ...headers(token) },
    });
    return { status: response.status, body: await response.json() };
  }
  return { listGroups, partnerPlatformGroup, platformGroup, quotedGroup, quotedGroupName };
}

describe('SCIM provider filter interoperability for Groups', () => {
  it('filters quoted Group display names through the bearer-authenticated HTTP endpoint', async () => {
    const { listGroups, partnerPlatformGroup, platformGroup, quotedGroup, quotedGroupName } =
      await createFilterFixture();
    const filter = 'displayName eq "MyPlatform BA SCIM - Admins"';
    const [workforce, partner, quoted, unsupported, invalid] = await Promise.all([
      listGroups(filter),
      listGroups(filter, 'partner-scim-token'),
      listGroups(
        `displayName eq ${JSON.stringify(quotedGroupName)} and externalId eq "research-and-development-admins"`,
      ),
      listGroups('displayName gt "MyPlatform BA SCIM - Admins"'),
      listGroups('displayName eq MyPlatform'),
    ]);
    expect(workforce).toMatchObject({
      status: 200,
      body: { totalResults: 1, Resources: [{ id: platformGroup.id }] },
    });
    expect(partner).toMatchObject({
      status: 200,
      body: { totalResults: 1, Resources: [{ id: partnerPlatformGroup.id }] },
    });
    expect(workforce.body).not.toMatchObject({
      Resources: expect.arrayContaining([{ id: partnerPlatformGroup.id }]),
    });
    expect(partner.body).not.toMatchObject({ Resources: expect.arrayContaining([{ id: platformGroup.id }]) });
    expect(quoted).toMatchObject({
      status: 200,
      body: { totalResults: 1, Resources: [{ id: quotedGroup.id, displayName: quotedGroupName }] },
    });
    expect(unsupported).toMatchObject({ status: 400, body: { scimType: 'invalidFilter' } });
    expect(invalid).toMatchObject({ status: 400, body: { scimType: 'invalidFilter' } });
  });

  it('applies the extended operators to Group displayName case-insensitively and externalId exactly', async () => {
    const { listGroups, platformGroup, quotedGroup } = await createFilterFixture();
    const cases: [string, string[]][] = [
      ['displayName ne "MyPlatform BA SCIM - Admins"', [quotedGroup.id]],
      ['displayName sw "myplatform"', [platformGroup.id]],
      ['displayName co "DEVELOPMENT"', [quotedGroup.id]],
      ['externalId pr', [quotedGroup.id]],
      ['externalId co "DEVELOPMENT"', []],
      ['displayName ew "admins" or externalId eq "x"', [platformGroup.id]],
      ['not (externalId pr)', [platformGroup.id]],
    ];
    for (const [filter, ids] of cases) {
      const { status, body } = await listGroups(filter);
      const resources =
        typeof body === 'object' && body !== null && 'Resources' in body ? body.Resources : [];
      const found = Array.isArray(resources)
        ? resources.map((resource: unknown) =>
            typeof resource === 'object' && resource !== null && 'id' in resource ? resource.id : undefined,
          )
        : [];
      expect({ filter, status, found }).toEqual({ filter, status: 200, found: ids });
    }
  });
});
