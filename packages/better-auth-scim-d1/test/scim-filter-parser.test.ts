// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/collection-query.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { parseSCIMCollectionQuery } from '../src/collection-query.ts';
import type { SCIMResourceType } from '../src/resource-schema-registry.ts';
import { parseSCIMFilter, SCIM_MAX_FILTER_EXPRESSIONS } from '../src/scim-filter.ts';

const parse = (resourceType: SCIMResourceType, filter: string) =>
  parseSCIMCollectionQuery(resourceType, { filter });
const expressions = (count: number) =>
  Array.from({ length: count }, (_, index) => `userName eq "user-${index}"`).join(' or ');
const compare = (attribute: string, operator: string, value: string) => ({
  kind: 'compare',
  attribute,
  operator,
  value,
});

describe('collection filters', () => {
  it.each([
    ['ID', 'id'],
    ['UsErNaMe', 'userName'],
    ['EXTERNALID', 'externalId'],
    ['Emails.Value', 'emails.value'],
    ['DisplayName', 'displayName'],
  ] as const)('canonicalizes the User %s attribute', (rawAttribute, attribute) => {
    expect(parse('User', `${rawAttribute} EQ "value"`)).toMatchObject({
      ok: true,
      value: { filter: compare(attribute, 'eq', 'value') },
    });
  });

  it.each([
    ['ID', 'id'],
    ['DisplayName', 'displayName'],
    ['EXTERNALID', 'externalId'],
  ] as const)('canonicalizes the Group %s attribute', (rawAttribute, attribute) => {
    expect(parse('Group', `${rawAttribute} eq "value"`)).toMatchObject({
      ok: true,
      value: { filter: compare(attribute, 'eq', 'value') },
    });
  });

  it('decodes quoted and escaped JSON string values', () => {
    expect(parse('User', 'UsErNaMe eq "Ada \\"Lovelace\\" \\\\ admin"')).toMatchObject({
      ok: true,
      value: { filter: compare('userName', 'eq', 'Ada "Lovelace" \\ admin') },
    });
  });

  it.each([
    ['displayName eq "MyPlatform BA SCIM - Admins"', 'MyPlatform BA SCIM - Admins'],
    ['displayName eq "Research and Development"', 'Research and Development'],
    ['displayName eq "Platform - \\"Admins\\""', 'Platform - "Admins"'],
  ] as const)('finds the top-level operator in %s', (filter, value) => {
    expect(parse('Group', filter)).toMatchObject({
      ok: true,
      value: { filter: compare('displayName', 'eq', value) },
    });
  });

  it('preserves top-level conjunctions when a quoted value contains and', () => {
    expect(
      parse(
        'Group',
        'displayName eq "Research and Development" and externalId eq "research-and-development"',
      ),
    ).toMatchObject({
      ok: true,
      value: {
        filter: {
          kind: 'and',
          filters: [
            compare('displayName', 'eq', 'Research and Development'),
            compare('externalId', 'eq', 'research-and-development'),
          ],
        },
      },
    });
  });

  // Upstream accepted only `eq` joined by `and`; this fork's grammar accepts `ne` and `pr`, so the
  // failures upstream reported for them, and for trailing text, are now syntax or value errors.
  it.each([
    ['Group', 'userName eq "ada"', 'unsupported-filter-attribute'],
    ['User', 'user Name eq "ada"', 'invalid-filter-syntax'],
    ['User', 'userName gt "ada"', 'unsupported-filter-operator'],
    ['Group', 'displayName le "MyPlatform BA SCIM - Admins"', 'unsupported-filter-operator'],
    ['User', 'userName eq ada', 'invalid-filter-value'],
    ['User', 'userName eq "ada" trailing', 'invalid-filter-syntax'],
    ['User', 'userName eq 7', 'invalid-filter-value'],
    ['User', 'userName eq true', 'invalid-filter-value'],
    ['Group', 'displayName eq "one" ne "two"', 'invalid-filter-syntax'],
    ['User', 'userName eq', 'invalid-filter-syntax'],
    ['User', '(userName eq "ada"', 'invalid-filter-syntax'],
    ['User', 'userName eq "ada" and', 'invalid-filter-syntax'],
  ] as const)('returns %s filter failures without throwing: %s', (resourceType, filter, code) => {
    expect(parse(resourceType, filter)).toMatchObject({
      ok: false,
      error: { code, parameter: 'filter', scimType: 'invalidFilter' },
    });
  });

  it.each([
    ['Group', 'displayName eq "unterminated'],
    ['Group', 'displayName] eq "Admins"'],
    ['User', 'emails[type eq "work".value eq "ada@example.com"'],
  ] as const)(
    'returns invalid filter syntax for malformed %s quote or bracket state',
    (resourceType, filter) => {
      expect(parse(resourceType, filter)).toMatchObject({
        ok: false,
        error: { code: 'invalid-filter-syntax', parameter: 'filter', scimType: 'invalidFilter' },
      });
    },
  );

  it('allows SCIM whitespace around the supported work-email value path', () => {
    expect(parse('User', 'emails[ type eq "work" ].value eq "ada@example.com"')).toMatchObject({
      ok: true,
      value: { filter: compare('emails.work.value', 'eq', 'ada@example.com') },
    });
  });
});

describe('the RFC 7644 filter grammar', () => {
  it.each(['eq', 'ne', 'co', 'sw', 'ew'] as const)('parses the %s comparison', (operator) => {
    expect(parseSCIMFilter('User', `userName ${operator.toUpperCase()} "ada"`)).toEqual({
      ok: true,
      value: compare('userName', operator, 'ada'),
    });
  });

  it('parses presence', () => {
    expect(parseSCIMFilter('User', 'externalId PR')).toEqual({
      ok: true,
      value: { kind: 'present', attribute: 'externalId' },
    });
  });

  it('parses or, not and parentheses', () => {
    expect(
      parseSCIMFilter('User', 'not (userName eq "a") or (displayName co "b" or emails.value sw "c")'),
    ).toEqual({
      ok: true,
      value: {
        kind: 'or',
        filters: [
          { kind: 'not', filter: compare('userName', 'eq', 'a') },
          { kind: 'or', filters: [compare('displayName', 'co', 'b'), compare('emails.value', 'sw', 'c')] },
        ],
      },
    });
  });

  it('binds and tighter than or', () => {
    expect(parseSCIMFilter('User', 'userName eq "a" or userName eq "b" and externalId pr')).toEqual({
      ok: true,
      value: {
        kind: 'or',
        filters: [
          compare('userName', 'eq', 'a'),
          {
            kind: 'and',
            filters: [compare('userName', 'eq', 'b'), { kind: 'present', attribute: 'externalId' }],
          },
        ],
      },
    });
    expect(parseSCIMFilter('User', '(userName eq "a" or userName eq "b") and externalId pr')).toMatchObject({
      ok: true,
      value: { kind: 'and', filters: [{ kind: 'or' }, { kind: 'present' }] },
    });
  });

  it(`accepts at most ${SCIM_MAX_FILTER_EXPRESSIONS} attribute expressions`, () => {
    expect(parseSCIMFilter('User', expressions(SCIM_MAX_FILTER_EXPRESSIONS))).toMatchObject({ ok: true });
    expect(parseSCIMFilter('User', expressions(SCIM_MAX_FILTER_EXPRESSIONS + 1))).toMatchObject({
      ok: false,
      error: { code: 'invalid-filter-syntax' },
    });
  });

  it.each(['gt', 'ge', 'lt', 'le'])('reports the ordering operator %s as unsupported', (operator) => {
    expect(parseSCIMFilter('User', `userName ${operator} "m"`)).toMatchObject({
      ok: false,
      error: { code: 'unsupported-filter-operator', detail: `filter operator ${operator} is not supported` },
    });
  });

  it('treats an empty or absent filter as no filter', () => {
    expect(parseSCIMFilter('User', undefined)).toEqual({ ok: true, value: undefined });
    expect(parseSCIMFilter('User', '   ')).toEqual({ ok: true, value: undefined });
  });

  it('accepts displayName on Users and rejects userName on Groups', () => {
    expect(parseSCIMFilter('User', 'displayName sw "Ada"')).toMatchObject({ ok: true });
    expect(parseSCIMFilter('Group', 'userName sw "Ada"')).toMatchObject({
      ok: false,
      error: { code: 'unsupported-filter-attribute' },
    });
  });
});
