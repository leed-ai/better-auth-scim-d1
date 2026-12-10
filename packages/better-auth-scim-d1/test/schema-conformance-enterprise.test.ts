// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/schema-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { SCIMEnterpriseUserResourceSchema, SCIMUserResourceSchema } from '../src/user-schema-discovery.ts';
import { OpenAPIUserResourceSchema } from '../src/user-schema-openapi.ts';
import { SCIM_ENTERPRISE_USER_SCHEMA } from '../src/user-schema-values.ts';
import { APIUserSchema } from '../src/user-schemas.ts';
import { getAttribute, getSubAttribute } from './support/schema-attributes.ts';

describe('SCIM Enterprise User schema conformance', () => {
  it('validates and advertises the built-in Enterprise User extension', () => {
    expect(SCIMEnterpriseUserResourceSchema.attributes.map((attribute) => attribute.name)).toEqual([
      'employeeNumber',
      'costCenter',
      'organization',
      'division',
      'department',
      'manager',
    ]);
    for (const attributeName of ['employeeNumber', 'costCenter', 'organization', 'division', 'department']) {
      expect(getAttribute(SCIMEnterpriseUserResourceSchema.attributes, attributeName)).toMatchObject({
        required: false,
        mutability: 'readWrite',
        returned: 'default',
      });
    }
    const manager = getAttribute(SCIMEnterpriseUserResourceSchema.attributes, 'manager');
    expect(manager).toMatchObject({
      type: 'complex',
      multiValued: false,
      mutability: 'readWrite',
      returned: 'default',
    });
    expect(getSubAttribute(manager, 'value')).toMatchObject({
      required: false,
      mutability: 'readWrite',
      returned: 'default',
    });
    expect(getSubAttribute(manager, '$ref')).toMatchObject({
      referenceTypes: ['User'],
      mutability: 'readWrite',
      returned: 'default',
    });
    expect(getSubAttribute(manager, 'displayName')).toMatchObject({
      mutability: 'readOnly',
      returned: 'default',
    });

    expect(
      APIUserSchema.parse({
        schemas: [SCIM_ENTERPRISE_USER_SCHEMA, SCIMUserResourceSchema.id],
        userName: 'entra-declared@example.com',
      }),
    ).toEqual({
      schemas: [SCIMUserResourceSchema.id, SCIM_ENTERPRISE_USER_SCHEMA],
      userName: 'entra-declared@example.com',
    });
    expect(
      APIUserSchema.parse({
        schemas: [SCIMUserResourceSchema.id, SCIM_ENTERPRISE_USER_SCHEMA],
        userName: 'entra-manager@example.com',
        [SCIM_ENTERPRISE_USER_SCHEMA]: {
          employeeNumber: ' 42 ',
          manager: ' manager-1 ',
        },
      }),
    ).toMatchObject({
      [SCIM_ENTERPRISE_USER_SCHEMA]: {
        employeeNumber: '42',
        manager: { value: 'manager-1' },
      },
    });
    expect(
      APIUserSchema.parse({
        schemas: [SCIMUserResourceSchema.id, SCIM_ENTERPRISE_USER_SCHEMA],
        userName: 'rfc-manager@example.com',
        [SCIM_ENTERPRISE_USER_SCHEMA]: {
          manager: {
            value: 'external-manager',
            $ref: 'https://directory.example/Users/external-manager',
            displayName: 'External Manager',
          },
        },
        password: 'not accepted',
        ims: [{ value: 'not accepted' }],
        photos: [{ value: 'not accepted' }],
        x509Certificates: [{ value: 'not accepted' }],
      }),
    ).toEqual({
      schemas: [SCIMUserResourceSchema.id, SCIM_ENTERPRISE_USER_SCHEMA],
      userName: 'rfc-manager@example.com',
      [SCIM_ENTERPRISE_USER_SCHEMA]: {
        manager: {
          value: 'external-manager',
          $ref: 'https://directory.example/Users/external-manager',
        },
      },
    });
    expect(
      APIUserSchema.parse({
        schemas: [SCIMUserResourceSchema.id, SCIM_ENTERPRISE_USER_SCHEMA],
        userName: 'entra-manager-array@example.com',
        [SCIM_ENTERPRISE_USER_SCHEMA]: {
          manager: [
            {
              value: 'manager-2',
              $ref: '/scim/v2/Users/manager-2',
              displayName: 'Manager Two',
            },
          ],
        },
      }),
    ).toMatchObject({
      [SCIM_ENTERPRISE_USER_SCHEMA]: {
        manager: {
          value: 'manager-2',
          $ref: '/scim/v2/Users/manager-2',
        },
      },
    });
    expect(
      APIUserSchema.parse({
        schemas: [SCIMUserResourceSchema.id, SCIM_ENTERPRISE_USER_SCHEMA],
        userName: 'reference-only-manager@example.com',
        [SCIM_ENTERPRISE_USER_SCHEMA]: {
          manager: {
            $ref: '/scim/v2/Users/manager-3',
            displayName: 'Ignored client display value',
          },
        },
      }),
    ).toMatchObject({
      [SCIM_ENTERPRISE_USER_SCHEMA]: {
        manager: { $ref: '/scim/v2/Users/manager-3' },
      },
    });
    expect(
      APIUserSchema.parse({
        schemas: [SCIMUserResourceSchema.id, SCIM_ENTERPRISE_USER_SCHEMA],
        userName: 'display-only-manager@example.com',
        [SCIM_ENTERPRISE_USER_SCHEMA]: {
          manager: { displayName: 'Ignored client display value' },
        },
      }),
    ).toEqual({
      schemas: [SCIMUserResourceSchema.id, SCIM_ENTERPRISE_USER_SCHEMA],
      userName: 'display-only-manager@example.com',
      [SCIM_ENTERPRISE_USER_SCHEMA]: {},
    });
    const undeclaredEnterpriseSchema = APIUserSchema.safeParse({
      schemas: [SCIMUserResourceSchema.id],
      userName: 'undeclared@example.com',
      [SCIM_ENTERPRISE_USER_SCHEMA]: { employeeNumber: '42' },
    });
    expect(undeclaredEnterpriseSchema.success).toBe(false);
    expect(undeclaredEnterpriseSchema.error?.issues[0]).toMatchObject({
      path: ['schemas'],
      message: expect.stringContaining(SCIM_ENTERPRISE_USER_SCHEMA),
    });
    expect(
      APIUserSchema.safeParse({
        schemas: [SCIMUserResourceSchema.id, 'urn:example:params:scim:schemas:extension:2.0:User'],
        userName: 'unknown@example.com',
      }).success,
    ).toBe(false);
    expect(
      APIUserSchema.safeParse({
        schemas: [SCIMUserResourceSchema.id, SCIM_ENTERPRISE_USER_SCHEMA],
        userName: 'invalid-manager@example.com',
        [SCIM_ENTERPRISE_USER_SCHEMA]: { manager: [] },
      }).success,
    ).toBe(false);
    expect(
      APIUserSchema.safeParse({
        schemas: [SCIMUserResourceSchema.id],
        userName: 'invalid-boolean@example.com',
        phoneNumbers: [{ value: '+1-555-0100', primary: 'true' }],
      }).success,
    ).toBe(false);
  });

  it('requires only fields that survive every response projection', () => {
    expect(OpenAPIUserResourceSchema.required).toEqual(['schemas', 'id']);
    expect(OpenAPIUserResourceSchema.properties).toHaveProperty('externalId');
    expect(OpenAPIUserResourceSchema.properties).toHaveProperty('title');
    expect(OpenAPIUserResourceSchema.properties).toHaveProperty('phoneNumbers');
    expect(OpenAPIUserResourceSchema.properties).toHaveProperty(SCIM_ENTERPRISE_USER_SCHEMA);
    expect(
      OpenAPIUserResourceSchema.properties[SCIM_ENTERPRISE_USER_SCHEMA].properties.manager.properties,
    ).not.toHaveProperty('displayName');
    expect(OpenAPIUserResourceSchema.properties.schemas.items.enum).toEqual([
      SCIMUserResourceSchema.id,
      SCIM_ENTERPRISE_USER_SCHEMA,
    ]);
    expect(OpenAPIUserResourceSchema.properties.name).not.toHaveProperty('required');
    expect(OpenAPIUserResourceSchema.properties.emails.items).not.toHaveProperty('required');
    expect(OpenAPIUserResourceSchema.properties.meta).not.toHaveProperty('required');
  });
});
