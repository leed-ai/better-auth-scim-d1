// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/schema-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { SCIMUserResourceSchema } from '../src/user-schema-discovery.ts';
import { APIUserSchema, SCIMCanonicalUserAttributesSchema } from '../src/user-schemas.ts';

describe('SCIM multi-valued User attribute conformance', () => {
  it('requires unique case-insensitive defined types on User multi-valued attributes', () => {
    const duplicateTypeCases = [
      {
        attribute: 'emails',
        values: [
          { value: 'first@example.com', type: 'Work', primary: true },
          { value: 'second@example.com', type: 'work' },
        ],
      },
      {
        attribute: 'phoneNumbers',
        values: [
          { value: '+1-555-0100', type: 'Work' },
          { value: '+1-555-0101', type: 'work' },
        ],
      },
      {
        attribute: 'addresses',
        values: [
          { formatted: 'First office', type: 'Work' },
          { formatted: 'Second office', type: 'work' },
        ],
      },
      {
        attribute: 'roles',
        values: [
          { value: 'first-role', type: 'Work' },
          { value: 'second-role', type: 'work' },
        ],
      },
      {
        attribute: 'entitlements',
        values: [
          { value: 'first-entitlement', type: 'Work' },
          { value: 'second-entitlement', type: 'work' },
        ],
      },
    ] as const;

    for (const { attribute, values } of duplicateTypeCases) {
      expect([
        attribute,
        APIUserSchema.safeParse({
          schemas: [SCIMUserResourceSchema.id],
          userName: `${attribute}@example.com`,
          [attribute]: values,
        }).success,
      ]).toEqual([attribute, false]);
      expect([
        `${attribute} canonical`,
        SCIMCanonicalUserAttributesSchema.safeParse({
          schemas: [SCIMUserResourceSchema.id],
          name: { formatted: 'Typed User' },
          emails: attribute === 'emails' ? values : [{ value: 'typed@example.com', primary: true }],
          ...(attribute === 'emails' ? {} : { [attribute]: values }),
        }).success,
      ]).toEqual([`${attribute} canonical`, false]);
    }

    expect(
      APIUserSchema.safeParse({
        schemas: [SCIMUserResourceSchema.id],
        userName: 'untyped@example.com',
        emails: [{ value: 'first@example.com', primary: true }, { value: 'second@example.com' }],
        phoneNumbers: [{ value: '+1-555-0100' }, { value: '+1-555-0101' }],
        addresses: [{ formatted: 'First office' }, { formatted: 'Second office' }],
        roles: [{ value: 'first-role' }, { value: 'second-role' }],
        entitlements: [{ value: 'first-entitlement' }, { value: 'second-entitlement' }],
      }).success,
    ).toBe(true);
  });

  it('rejects an address whose only content is its type or primary flag', () => {
    expect(
      APIUserSchema.safeParse({
        schemas: [SCIMUserResourceSchema.id],
        userName: 'typeless-address@example.com',
        addresses: [{ type: 'work' }],
      }).success,
    ).toBe(false);
    expect(
      APIUserSchema.safeParse({
        schemas: [SCIMUserResourceSchema.id],
        userName: 'primary-only-address@example.com',
        addresses: [{ type: 'work', primary: true }],
      }).success,
    ).toBe(false);
    expect(
      APIUserSchema.safeParse({
        schemas: [SCIMUserResourceSchema.id],
        userName: 'content-address@example.com',
        addresses: [{ type: 'work', locality: 'Cambridge' }],
      }).success,
    ).toBe(true);
  });
});
