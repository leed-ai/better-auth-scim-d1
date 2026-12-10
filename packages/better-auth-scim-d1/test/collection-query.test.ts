// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/collection-query.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { parseSCIMAttributeProjection, parseSCIMCollectionQuery } from '../src/collection-query.ts';

const SCIM_ENTERPRISE_USER_SCHEMA = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

describe('parseSCIMCollectionQuery', () => {
  it('defaults classic pagination to the first page capped at 100 resources', () => {
    expect(parseSCIMCollectionQuery('User', {})).toEqual({
      ok: true,
      value: {
        filter: undefined,
        pagination: { count: 100, offset: 0, startIndex: 1 },
        projection: { mode: 'default' },
      },
    });
  });

  it('keeps the filter attribute specific to the resource', () => {
    expect(parseSCIMCollectionQuery('User', { filter: 'userName eq "ada@example.com"' })).toMatchObject({
      ok: true,
      value: { filter: { kind: 'compare', attribute: 'userName' } },
    });
    expect(parseSCIMCollectionQuery('Group', { filter: 'displayName eq "Engineering"' })).toMatchObject({
      ok: true,
      value: { filter: { kind: 'compare', attribute: 'displayName' } },
    });
    expect(parseSCIMCollectionQuery('Group', { filter: 'userName eq "ada"' })).toMatchObject({
      ok: false,
      error: { code: 'unsupported-filter-attribute' },
    });
  });
});

describe('collection pagination', () => {
  it('normalizes one-based indexes and bounds count to the server maximum', () => {
    expect(parseSCIMCollectionQuery('User', { startIndex: '0', count: '500' })).toMatchObject({
      value: { pagination: { startIndex: 1, offset: 0, count: 100 } },
    });
    expect(parseSCIMCollectionQuery('User', { startIndex: '42', count: '25' })).toMatchObject({
      value: { pagination: { startIndex: 42, offset: 41, count: 25 } },
    });
    expect(parseSCIMCollectionQuery('User', { startIndex: -4, count: -10 })).toMatchObject({
      value: { pagination: { startIndex: 1, offset: 0, count: 0 } },
    });
  });

  it.each([
    ['startIndex', '1.5', 'invalid-start-index'],
    ['startIndex', 'next', 'invalid-start-index'],
    ['count', Number.POSITIVE_INFINITY, 'invalid-count'],
    ['count', '2e2', 'invalid-count'],
  ] as const)('returns a typed failure for invalid %s values', (parameter, value, code) => {
    expect(parseSCIMCollectionQuery('User', { [parameter]: value })).toMatchObject({
      ok: false,
      error: { code, parameter, scimType: 'invalidValue' },
    });
  });
});

describe('parseSCIMAttributeProjection', () => {
  it('normalizes and de-duplicates included attribute paths', () => {
    expect(
      parseSCIMAttributeProjection('User', { attributes: ['userName, Name.GivenName', 'USERNAME'] }),
    ).toEqual({
      ok: true,
      value: { mode: 'include', attributes: new Set(['username', 'name.givenname']) },
    });
  });

  it('normalizes excluded attribute paths', () => {
    expect(parseSCIMAttributeProjection('Group', { excludedAttributes: 'Members, Meta.Version' })).toEqual({
      ok: true,
      value: { mode: 'exclude', excludedAttributes: new Set(['members', 'meta.version']) },
    });
  });

  it('resolves qualified Enterprise User paths by their longest schema URI', () => {
    expect(
      parseSCIMAttributeProjection('User', {
        attributes: [
          SCIM_ENTERPRISE_USER_SCHEMA,
          `${SCIM_ENTERPRISE_USER_SCHEMA.toUpperCase()}:department`,
          `${SCIM_ENTERPRISE_USER_SCHEMA}:manager.value`,
        ],
      }),
    ).toEqual({
      ok: true,
      value: {
        mode: 'include',
        attributes: new Set([
          SCIM_ENTERPRISE_USER_SCHEMA.toLowerCase(),
          `${SCIM_ENTERPRISE_USER_SCHEMA.toLowerCase()}.department`,
          `${SCIM_ENTERPRISE_USER_SCHEMA.toLowerCase()}.manager.value`,
        ]),
      },
    });
  });

  it('rejects simultaneous attributes and excludedAttributes', () => {
    expect(
      parseSCIMAttributeProjection('User', { attributes: 'userName', excludedAttributes: 'emails' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'conflicting-attribute-projection', parameter: 'attributes', scimType: 'invalidValue' },
    });
  });

  it('rejects malformed attribute lists', () => {
    expect(parseSCIMAttributeProjection('User', { attributes: 'userName,,emails' })).toMatchObject({
      ok: false,
      error: { code: 'invalid-attribute-list', parameter: 'attributes' },
    });
  });
});
