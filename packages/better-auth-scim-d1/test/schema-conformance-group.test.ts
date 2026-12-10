// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/schema-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { APIGroupSchema, OpenAPIGroupResourceSchema, SCIMGroupResourceSchema } from '../src/group-schemas.ts';
import { SCIM_RESOURCE_SCHEMA_REGISTRY } from '../src/resource-schema-registry.ts';
import { getAttribute, getSubAttribute } from './support/schema-attributes.ts';

const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';

describe('SCIM core Group schema conformance', () => {
  it('uses one registry for Group validation, discovery, and query capabilities', () => {
    expect(SCIM_RESOURCE_SCHEMA_REGISTRY.Group).toMatchObject({
      type: 'Group',
      schemaId: GROUP_SCHEMA,
      filterAttributes: ['id', 'displayName', 'externalId'],
    });
    expect(SCIM_RESOURCE_SCHEMA_REGISTRY.Group.inputSchema).toBe(APIGroupSchema);
    expect(SCIM_RESOURCE_SCHEMA_REGISTRY.Group.discoverySchema).toBe(SCIMGroupResourceSchema);
  });

  it('advertises canonical User-only Group memberships', () => {
    expect(SCIMGroupResourceSchema.attributes.map((attribute) => attribute.name)).toEqual([
      'displayName',
      'members',
    ]);
    expect(getAttribute(SCIMGroupResourceSchema.attributes, 'displayName')).toMatchObject({
      required: true,
      caseExact: false,
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'server',
    });
    const members = getAttribute(SCIMGroupResourceSchema.attributes, 'members');
    expect(members).toMatchObject({
      required: false,
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'none',
    });
    expect(members.subAttributes?.map((attribute) => attribute.name)).toEqual([
      'value',
      '$ref',
      'display',
      'type',
    ]);
    expect(getSubAttribute(members, 'value')).toMatchObject({
      required: true,
      caseExact: false,
      mutability: 'immutable',
      returned: 'default',
      uniqueness: 'none',
    });
    expect(getSubAttribute(members, '$ref')).toMatchObject({
      referenceTypes: ['User'],
      mutability: 'immutable',
      returned: 'default',
    });
    expect(getSubAttribute(members, 'display')).toMatchObject({
      mutability: 'readOnly',
      returned: 'default',
    });
    expect(getSubAttribute(members, 'type')).toMatchObject({
      canonicalValues: ['User'],
      mutability: 'immutable',
      returned: 'default',
    });
    expect(APIGroupSchema.safeParse({ displayName: 'Engineering', members: [{}] }).success).toBe(false);
    expect(
      APIGroupSchema.parse({
        schemas: [GROUP_SCHEMA],
        displayName: 'Engineering',
        members: [
          {
            value: 'scim-user-id',
            $ref: 'https://example.com/scim/v2/Users/scim-user-id',
            display: 'not persisted',
            type: 'User',
          },
        ],
      }),
    ).toEqual({
      schemas: [GROUP_SCHEMA],
      displayName: 'Engineering',
      members: [{ value: 'scim-user-id', type: 'User' }],
    });
  });

  it('requires only Group fields that survive every response projection', () => {
    expect(OpenAPIGroupResourceSchema.required).toEqual(['schemas', 'id']);
    expect(OpenAPIGroupResourceSchema.properties.members.items).not.toHaveProperty('required');
    expect(OpenAPIGroupResourceSchema.properties.meta).not.toHaveProperty('required');
  });
});
