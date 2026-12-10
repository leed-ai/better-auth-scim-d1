// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/schema-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { betterAuth } from 'better-auth';
import { openAPI } from 'better-auth/plugins';
import { describe, expect, it } from 'vite-plus/test';

import { scimD1 } from '../src/scim-d1.ts';
import { SCIM_RESOURCE_SCHEMA_REGISTRY } from '../src/resource-schema-registry.ts';
import {
  SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR,
  SCIMEnterpriseUserResourceSchema,
  SCIMUserResourceSchema,
} from '../src/user-schema-discovery.ts';
import { OpenAPIUserResourceSchema } from '../src/user-schema-openapi.ts';
import { SCIM_ENTERPRISE_USER_SCHEMA, SCIMEnterpriseUserInputSchema } from '../src/user-schema-values.ts';
import { APIUserSchema } from '../src/user-schemas.ts';
import { BASE_URL, SECRET } from './support/auth.ts';
import { emptyDatabase, migrateDatabase, testDatabase } from './support/database.ts';
import { getAttribute, getSubAttribute } from './support/schema-attributes.ts';

describe('SCIM core schema conformance', () => {
  it('uses one registry for validation, discovery, and query capabilities', () => {
    expect(SCIM_RESOURCE_SCHEMA_REGISTRY.User).toMatchObject({
      type: 'User',
      schemaId: 'urn:ietf:params:scim:schemas:core:2.0:User',
      schemas: [
        { id: 'urn:ietf:params:scim:schemas:core:2.0:User', required: true },
        { id: SCIM_ENTERPRISE_USER_SCHEMA, required: false, canonicalAttribute: 'enterprise' },
      ],
    });
    expect(SCIM_RESOURCE_SCHEMA_REGISTRY.User.filterAttributes).toEqual(
      expect.arrayContaining(['id', 'userName', 'externalId', 'emails.value', 'emails.work.value']),
    );
    expect(SCIM_RESOURCE_SCHEMA_REGISTRY.User.inputSchema).toBe(APIUserSchema);
    expect(SCIM_RESOURCE_SCHEMA_REGISTRY.User.discoverySchema).toBe(SCIMUserResourceSchema);
    expect(SCIM_RESOURCE_SCHEMA_REGISTRY.User.schemas[1]?.discoverySchema).toBe(
      SCIMEnterpriseUserResourceSchema,
    );
    const enterpriseDescriptor = SCIM_RESOURCE_SCHEMA_REGISTRY.User.schemas[1];
    expect(enterpriseDescriptor).toBe(SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR);
    expect(enterpriseDescriptor?.inputSchema).toBe(SCIMEnterpriseUserInputSchema);
    expect(enterpriseDescriptor?.responseAttribute).toBe(SCIM_ENTERPRISE_USER_SCHEMA);
    expect(enterpriseDescriptor?.openAPISchema).toBe(
      OpenAPIUserResourceSchema.properties[SCIM_ENTERPRISE_USER_SCHEMA],
    );
  });

  it('advertises the SCIM response media type through OpenAPI', async () => {
    await emptyDatabase();
    await migrateDatabase({ secret: SECRET, baseURL: BASE_URL });
    const { api } = betterAuth({
      database: testDatabase(),
      secret: SECRET,
      baseURL: BASE_URL,
      plugins: [
        scimD1({
          database: testDatabase(),
          connections: [
            {
              id: 'open-api',
              credentials: [{ type: 'bearer', id: 'open-api-token', token: 'open-api-token' }],
            },
          ],
        }),
        openAPI(),
      ],
    });
    const openAPISchema = await api.generateOpenAPISchema();
    expect(openAPISchema.paths).toMatchObject({
      '/scim/v2/Users': {
        post: {
          responses: {
            '201': {
              content: {
                'application/scim+json': {
                  schema: {
                    properties: {
                      title: { type: 'string' },
                      phoneNumbers: { type: 'array', maxItems: 10 },
                      [SCIM_ENTERPRISE_USER_SCHEMA]: {
                        type: 'object',
                        properties: { manager: { type: 'object' } },
                      },
                      schemas: {
                        items: {
                          enum: ['urn:ietf:params:scim:schemas:core:2.0:User', SCIM_ENTERPRISE_USER_SCHEMA],
                        },
                      },
                    },
                  },
                },
              },
            },
            '400': { content: { 'application/scim+json': expect.any(Object) } },
          },
        },
      },
    });
  });

  it('advertises only the persisted User profile', () => {
    expect(SCIMUserResourceSchema.attributes.map((attribute) => attribute.name)).toEqual([
      'userName',
      'displayName',
      'active',
      'name',
      'emails',
      'title',
      'userType',
      'preferredLanguage',
      'locale',
      'timezone',
      'phoneNumbers',
      'addresses',
      'roles',
      'entitlements',
    ]);
    expect(SCIMUserResourceSchema.attributes).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'id' }),
        expect.objectContaining({ name: 'externalId' }),
      ]),
    );

    const userName = getAttribute(SCIMUserResourceSchema.attributes, 'userName');
    expect(userName).toMatchObject({
      required: true,
      caseExact: false,
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'server',
    });

    const displayName = getAttribute(SCIMUserResourceSchema.attributes, 'displayName');
    expect(displayName).toMatchObject({
      required: false,
      caseExact: false,
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'none',
    });

    const name = getAttribute(SCIMUserResourceSchema.attributes, 'name');
    expect(name).toMatchObject({
      required: false,
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'none',
    });
    expect(name.subAttributes?.map((attribute) => attribute.name)).toEqual([
      'formatted',
      'givenName',
      'familyName',
      'middleName',
      'honorificPrefix',
      'honorificSuffix',
    ]);
    expect(getSubAttribute(name, 'formatted')).toMatchObject({
      required: false,
      caseExact: false,
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'none',
    });

    const emails = getAttribute(SCIMUserResourceSchema.attributes, 'emails');
    expect(emails).toMatchObject({
      required: false,
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'none',
    });
    expect(emails.subAttributes?.map((attribute) => attribute.name)).toEqual(['value', 'type', 'primary']);
    expect(getSubAttribute(emails, 'value')).toMatchObject({
      required: true,
      caseExact: false,
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'none',
    });
    expect(getSubAttribute(emails, 'primary')).toMatchObject({
      required: false,
      mutability: 'readWrite',
      returned: 'default',
    });

    for (const attributeName of ['title', 'userType', 'preferredLanguage', 'locale', 'timezone']) {
      expect(getAttribute(SCIMUserResourceSchema.attributes, attributeName)).toMatchObject({
        required: false,
        mutability: 'readWrite',
        returned: 'default',
      });
    }
    for (const attributeName of ['phoneNumbers', 'addresses', 'roles', 'entitlements']) {
      expect(getAttribute(SCIMUserResourceSchema.attributes, attributeName)).toMatchObject({
        multiValued: true,
        required: false,
        mutability: 'readWrite',
        returned: 'default',
      });
    }

    expect(APIUserSchema.safeParse({ userName: '' }).success).toBe(false);
    expect(
      APIUserSchema.safeParse({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        userName: 'directory-user-without-email',
      }).success,
    ).toBe(false);
    expect(
      APIUserSchema.safeParse({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        userName: 'directory-user',
        emails: [{ value: `${'a'.repeat(255)}@example.com`, primary: true }],
      }).success,
    ).toBe(false);
    expect(
      APIUserSchema.safeParse({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        userName: 'ada@example.com',
        emails: [
          { value: 'first@example.com', type: 'work' },
          { value: 'second@example.com', type: 'WORK' },
        ],
      }).success,
    ).toBe(false);
    expect(
      APIUserSchema.parse({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
        userName: 'ADA@EXAMPLE.COM',
        name: {
          formatted: 'Ada Lovelace',
          givenName: 'Ada',
        },
      }),
    ).toEqual({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'ADA@EXAMPLE.COM',
      name: { formatted: 'Ada Lovelace', givenName: 'Ada' },
    });
  });
});
