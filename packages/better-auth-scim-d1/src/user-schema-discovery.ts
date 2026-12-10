// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-schemas.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import {
  type SCIMDiscoveryAttribute,
  SCIMEnterpriseUserCanonicalSchema,
  SCIMEnterpriseUserInputSchema,
  SCIM_ENTERPRISE_USER_SCHEMA,
  SCIM_SCHEMA_SCHEMA,
  SCIM_USER_SCHEMA,
} from './user-schema-values.ts';

export function stringAttribute(
  name: string,
  description: string,
  options: {
    required?: boolean;
    mutability?: 'readOnly' | 'readWrite';
    uniqueness?: 'none' | 'server';
  } = {},
) {
  return {
    name,
    type: 'string',
    multiValued: false,
    description,
    required: options.required ?? false,
    caseExact: false,
    mutability: options.mutability ?? 'readWrite',
    returned: 'default',
    uniqueness: options.uniqueness ?? 'none',
  };
}

export function typeSubAttribute() {
  return {
    ...stringAttribute('type', "A label indicating the attribute's function."),
  };
}

export function primarySubAttribute() {
  return {
    name: 'primary',
    type: 'boolean',
    multiValued: false,
    description: 'Whether this is the primary value for the attribute.',
    required: false,
    mutability: 'readWrite',
    returned: 'default',
  };
}

export function multiValuedAttribute(
  name: string,
  description: string,
  subAttributes: readonly SCIMDiscoveryAttribute[],
) {
  return {
    name,
    type: 'complex',
    multiValued: true,
    description,
    required: false,
    subAttributes,
    mutability: 'readWrite',
    returned: 'default',
    uniqueness: 'none',
  };
}

export const SCIMUserResourceSchema = {
  id: SCIM_USER_SCHEMA,
  schemas: [SCIM_SCHEMA_SCHEMA],
  name: 'User',
  description: 'User Account',
  attributes: [
    stringAttribute('userName', 'Unique identifier for the User within its provisioning connection.', {
      required: true,
      uniqueness: 'server',
    }),
    stringAttribute('displayName', 'The name of the User, suitable for display to end-users.'),
    {
      name: 'active',
      type: 'boolean',
      multiValued: false,
      description: "A Boolean value indicating the User's administrative status.",
      required: false,
      mutability: 'readWrite',
      returned: 'default',
    },
    {
      name: 'name',
      type: 'complex',
      multiValued: false,
      description: "The components of the User's real name.",
      required: false,
      subAttributes: [
        stringAttribute('formatted', 'The complete formatted name.'),
        stringAttribute('givenName', 'The given name of the User.'),
        stringAttribute('familyName', 'The family name of the User.'),
        stringAttribute('middleName', 'The middle name of the User.'),
        stringAttribute('honorificPrefix', 'The honorific prefix of the User.'),
        stringAttribute('honorificSuffix', 'The honorific suffix of the User.'),
      ],
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'none',
    },
    multiValuedAttribute('emails', 'Email addresses for the User.', [
      stringAttribute('value', 'Email address for the User.', {
        required: true,
      }),
      typeSubAttribute(),
      primarySubAttribute(),
    ]),
    stringAttribute('title', "The User's title."),
    stringAttribute('userType', "The User's relationship to the organization."),
    stringAttribute('preferredLanguage', "The User's preferred written or spoken language."),
    stringAttribute('locale', "The User's default location."),
    stringAttribute('timezone', "The User's time zone."),
    multiValuedAttribute('phoneNumbers', 'Phone numbers for the User.', [
      stringAttribute('value', 'Phone number for the User.', {
        required: true,
      }),
      typeSubAttribute(),
      primarySubAttribute(),
    ]),
    multiValuedAttribute('addresses', 'Postal addresses for the User.', [
      stringAttribute('formatted', 'The complete formatted address.'),
      stringAttribute('streetAddress', 'The full street address.'),
      stringAttribute('locality', 'The city or locality.'),
      stringAttribute('region', 'The state or region.'),
      stringAttribute('postalCode', 'The postal code.'),
      stringAttribute('country', 'The country.'),
      typeSubAttribute(),
      primarySubAttribute(),
    ]),
    multiValuedAttribute('roles', 'Roles for the User.', [
      stringAttribute('value', 'The role value.', { required: true }),
      stringAttribute('display', 'A human-readable role name.'),
      typeSubAttribute(),
      primarySubAttribute(),
    ]),
    multiValuedAttribute('entitlements', 'Entitlements for the User.', [
      stringAttribute('value', 'The entitlement value.', { required: true }),
      stringAttribute('display', 'A human-readable entitlement name.'),
      typeSubAttribute(),
      primarySubAttribute(),
    ]),
  ],
  meta: {
    resourceType: 'Schema',
    location: `/scim/v2/Schemas/${SCIM_USER_SCHEMA}`,
  },
};

export const SCIMEnterpriseUserResourceSchema = {
  id: SCIM_ENTERPRISE_USER_SCHEMA,
  schemas: [SCIM_SCHEMA_SCHEMA],
  name: 'EnterpriseUser',
  description: 'Enterprise User',
  attributes: [
    stringAttribute('employeeNumber', 'A number assigned to the User.'),
    stringAttribute('costCenter', "The User's cost center."),
    stringAttribute('organization', "The User's organization."),
    stringAttribute('division', "The User's division."),
    stringAttribute('department', "The User's department."),
    {
      name: 'manager',
      type: 'complex',
      multiValued: false,
      description: "The User's manager.",
      required: false,
      subAttributes: [
        stringAttribute('value', "The manager's identifier.", {
          required: false,
        }),
        {
          name: '$ref',
          type: 'reference',
          referenceTypes: ['User'],
          multiValued: false,
          description: "The URI of the manager's SCIM User resource.",
          required: false,
          caseExact: false,
          mutability: 'readWrite',
          returned: 'default',
          uniqueness: 'none',
        },
        stringAttribute('displayName', "The manager's display name.", {
          mutability: 'readOnly',
        }),
      ],
      mutability: 'readWrite',
      returned: 'default',
      uniqueness: 'none',
    },
  ],
  meta: {
    resourceType: 'Schema',
    location: `/scim/v2/Schemas/${SCIM_ENTERPRISE_USER_SCHEMA}`,
  },
};

export const OpenAPIEnterpriseUserSchema = {
  type: 'object',
  properties: {
    employeeNumber: { type: 'string', maxLength: 256 },
    costCenter: { type: 'string', maxLength: 256 },
    organization: { type: 'string', maxLength: 1_024 },
    division: { type: 'string', maxLength: 1_024 },
    department: { type: 'string', maxLength: 1_024 },
    manager: {
      type: 'object',
      properties: {
        value: { type: 'string', maxLength: 256 },
        $ref: { type: 'string', maxLength: 2_048 },
      },
    },
  },
} as const;

/**
 * Complete protocol and storage behavior for the standard Enterprise User
 * extension.
 */
export const SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR = {
  kind: 'extension',
  id: SCIM_ENTERPRISE_USER_SCHEMA,
  required: false,
  inputPathAliases: [
    {
      path: 'manager',
      relativePath: 'manager',
    },
  ],
  inputSchema: SCIMEnterpriseUserInputSchema,
  canonicalSchema: SCIMEnterpriseUserCanonicalSchema,
  canonicalAttribute: 'enterprise',
  responseAttribute: SCIM_ENTERPRISE_USER_SCHEMA,
  discoverySchema: SCIMEnterpriseUserResourceSchema,
  openAPISchema: OpenAPIEnterpriseUserSchema,
} as const;

export const SCIM_CORE_USER_SCHEMA_DESCRIPTOR = {
  kind: 'core',
  id: SCIM_USER_SCHEMA,
  required: true,
  discoverySchema: SCIMUserResourceSchema,
} as const;

/**
 * Ordered built-in schema descriptors for the SCIM User resource.
 *
 * Validation, discovery, ResourceType metadata, OpenAPI, persistence, and
 * response serialization consume these descriptors.
 */
export const SCIM_USER_SCHEMA_DESCRIPTORS = [
  SCIM_CORE_USER_SCHEMA_DESCRIPTOR,
  SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR,
] as const;

export const supportedUserSchemaIds: ReadonlySet<string> = new Set(
  SCIM_USER_SCHEMA_DESCRIPTORS.map((descriptor) => descriptor.id),
);
