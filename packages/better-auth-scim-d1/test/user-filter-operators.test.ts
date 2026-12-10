// SPDX-License-Identifier: MIT
import { beforeAll, describe, expect, it } from 'vite-plus/test';

import { createTestAuth, scimHeaders } from './support/auth.ts';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const TOKEN = 'filter-token';

type Instance = Awaited<ReturnType<typeof createTestAuth>>;
let instance: Instance;

async function total(filter: string): Promise<number> {
  const response = await instance.request(`/scim/v2/Users?filter=${encodeURIComponent(filter)}`, {
    headers: scimHeaders(TOKEN),
  });
  const body = await response.json<{ totalResults?: number }>();
  if (response.status !== 200) throw new Error(`${filter}: ${response.status} ${JSON.stringify(body)}`);
  return body.totalResults ?? -1;
}

describe('User collection filters on D1', () => {
  beforeAll(async () => {
    instance = await createTestAuth({
      connections: [{ id: 'workforce', credentials: [{ type: 'bearer', id: 'filter', token: TOKEN }] }],
    });
    const create = async (body: Record<string, unknown>) => {
      const response = await instance.request('/scim/v2/Users', {
        method: 'POST',
        headers: scimHeaders(TOKEN),
        body: JSON.stringify({ schemas: [USER_SCHEMA], ...body }),
      });
      if (response.status !== 201) throw new Error(await response.text());
    };
    await create({
      userName: 'Ada.Lovelace@Example.com',
      externalId: 'Ext-Ada',
      displayName: 'Ada Lovelace',
      emails: [
        { value: 'ada@example.com', type: 'work', primary: true },
        { value: 'countess@lovelace.example', type: 'home' },
      ],
    });
    await create({
      userName: 'grace.hopper@navy.example',
      externalId: 'ext-grace',
      displayName: 'Grace Hopper',
      emails: [{ value: 'grace@navy.example', type: 'work', primary: true }],
    });
    await create({ userName: 'linus@example.com', displayName: 'Linus' });
  });

  it.each([
    ['userName eq "ada.lovelace@example.com"', 1],
    ['userName eq "ADA.LOVELACE@EXAMPLE.COM"', 1],
    ['userName ne "ada.lovelace@example.com"', 2],
    ['userName co "HOPPER"', 1],
    ['userName sw "ada."', 1],
    ['userName ew "@EXAMPLE.COM"', 2],
    ['userName pr', 3],
  ] as const)('matches userName case-insensitively: %s', async (filter, expected) => {
    expect(await total(filter)).toBe(expected);
  });

  it.each([
    ['externalId eq "Ext-Ada"', 1],
    ['externalId eq "ext-ada"', 0],
    ['externalId co "xt-"', 2],
    ['externalId sw "Ext"', 1],
    ['externalId sw "ext"', 1],
    ['externalId ew "grace"', 1],
    ['externalId ne "Ext-Ada"', 2],
    ['externalId pr', 2],
    ['not (externalId pr)', 1],
  ] as const)('matches externalId case-sensitively: %s', async (filter, expected) => {
    expect(await total(filter)).toBe(expected);
  });

  it.each([
    ['emails.value eq "ADA@EXAMPLE.COM"', 1],
    ['emails.value eq "countess@lovelace.example"', 1],
    ['emails co "LOVELACE"', 1],
    ['emails.value co "example"', 3],
    ['emails.value sw "grace@"', 1],
    ['emails.value ew "navy.example"', 1],
    ['emails.value ne "ada@example.com"', 2],
    ['emails[type eq "work"].value eq "ada@example.com"', 1],
    ['emails[type eq "work"].value eq "countess@lovelace.example"', 0],
    ['emails.value pr', 3],
    ['emails.value co "a|b"', 0],
  ] as const)('matches email values case-insensitively: %s', async (filter, expected) => {
    expect(await total(filter)).toBe(expected);
  });

  it.each([
    ['displayName eq "ada lovelace"', 1],
    ['displayName co "HOP"', 1],
    ['displayName sw "li"', 1],
    ['displayName ew "LACE"', 1],
    ['displayName pr', 3],
  ] as const)('matches displayName case-insensitively: %s', async (filter, expected) => {
    expect(await total(filter)).toBe(expected);
  });

  it.each([
    ['userName sw "ada" or userName sw "grace"', 2],
    ['userName sw "ada" and externalId eq "ext-grace"', 0],
    ['userName sw "linus" or userName sw "grace" and externalId eq "Ext-Ada"', 1],
    ['(userName sw "linus" or userName sw "grace") and externalId eq "ext-grace"', 1],
    ['not (userName sw "ada" or displayName eq "linus")', 1],
    ['not (emails.value co "example") or externalId eq "Ext-Ada"', 1],
  ] as const)('combines expressions with and, or, not and parentheses: %s', async (filter, expected) => {
    expect(await total(filter)).toBe(expected);
  });

  it('answers a filter beyond the expression cap as invalidFilter', async () => {
    const filter = Array.from({ length: 11 }, (_, index) => `userName eq "u${index}"`).join(' or ');
    const response = await instance.request(`/scim/v2/Users?filter=${encodeURIComponent(filter)}`, {
      headers: scimHeaders(TOKEN),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ scimType: 'invalidFilter' });
  });
});
