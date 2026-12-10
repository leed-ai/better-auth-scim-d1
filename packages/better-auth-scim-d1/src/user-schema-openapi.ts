// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-schemas.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import {
  SCIM_MAX_MULTI_VALUE_COUNT,
  SCIM_MAX_STRUCTURED_VALUE_COUNT,
  SCIM_RESOURCE_TYPE_SCHEMA,
} from './user-schema-values.ts';
import {
  SCIM_CORE_USER_SCHEMA_DESCRIPTOR,
  SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR,
  SCIM_USER_SCHEMA_DESCRIPTORS,
} from './user-schema-discovery.ts';

export const complexMultiValueOpenAPISchema = {
  type: 'array',
  maxItems: SCIM_MAX_STRUCTURED_VALUE_COUNT,
};

export const commonMultiValueProperties = {
  type: { type: 'string', maxLength: 256 },
  primary: { type: 'boolean' },
};

export const OpenAPIUserResourceSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    externalId: { type: 'string', maxLength: 1_024 },
    meta: {
      type: 'object',
      properties: {
        resourceType: { type: 'string' },
        created: { type: 'string', format: 'date-time' },
        lastModified: { type: 'string', format: 'date-time' },
        location: { type: 'string' },
      },
    },
    userName: { type: 'string', maxLength: 512 },
    name: {
      type: 'object',
      properties: {
        formatted: { type: 'string', maxLength: 1_024 },
        givenName: { type: 'string', maxLength: 256 },
        familyName: { type: 'string', maxLength: 256 },
        middleName: { type: 'string', maxLength: 256 },
        honorificPrefix: { type: 'string', maxLength: 256 },
        honorificSuffix: { type: 'string', maxLength: 256 },
      },
    },
    displayName: { type: 'string', maxLength: 1_024 },
    title: { type: 'string', maxLength: 1_024 },
    userType: { type: 'string', maxLength: 256 },
    preferredLanguage: { type: 'string', maxLength: 256 },
    locale: { type: 'string', maxLength: 256 },
    timezone: { type: 'string', maxLength: 256 },
    active: { type: 'boolean' },
    emails: {
      type: 'array',
      maxItems: SCIM_MAX_MULTI_VALUE_COUNT,
      items: {
        type: 'object',
        properties: {
          value: { type: 'string', format: 'email', maxLength: 254 },
          ...commonMultiValueProperties,
        },
      },
    },
    phoneNumbers: {
      ...complexMultiValueOpenAPISchema,
      items: {
        type: 'object',
        properties: {
          value: { type: 'string', maxLength: 1_024 },
          ...commonMultiValueProperties,
        },
      },
    },
    addresses: {
      ...complexMultiValueOpenAPISchema,
      items: {
        type: 'object',
        properties: {
          formatted: { type: 'string', maxLength: 1_024 },
          streetAddress: { type: 'string', maxLength: 1_024 },
          locality: { type: 'string', maxLength: 256 },
          region: { type: 'string', maxLength: 256 },
          postalCode: { type: 'string', maxLength: 256 },
          country: { type: 'string', maxLength: 256 },
          ...commonMultiValueProperties,
        },
      },
    },
    roles: {
      ...complexMultiValueOpenAPISchema,
      items: {
        type: 'object',
        properties: {
          value: { type: 'string', maxLength: 1_024 },
          display: { type: 'string', maxLength: 1_024 },
          ...commonMultiValueProperties,
        },
      },
    },
    entitlements: {
      ...complexMultiValueOpenAPISchema,
      items: {
        type: 'object',
        properties: {
          value: { type: 'string', maxLength: 1_024 },
          display: { type: 'string', maxLength: 1_024 },
          ...commonMultiValueProperties,
        },
      },
    },
    [SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.responseAttribute]:
      SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.openAPISchema,
    schemas: {
      type: 'array',
      maxItems: SCIM_USER_SCHEMA_DESCRIPTORS.length,
      items: {
        type: 'string',
        enum: SCIM_USER_SCHEMA_DESCRIPTORS.map((descriptor) => descriptor.id),
      },
    },
  },
  required: ['schemas', 'id'] as string[],
} as const;

export const SCIMUserResourceType = {
  schemas: [SCIM_RESOURCE_TYPE_SCHEMA],
  id: 'User',
  name: 'User',
  endpoint: '/Users',
  description: 'User Account',
  schema: SCIM_CORE_USER_SCHEMA_DESCRIPTOR.id,
  schemaExtensions: SCIM_USER_SCHEMA_DESCRIPTORS.filter((descriptor) => !descriptor.required).map(
    (descriptor) => ({
      schema: descriptor.id,
      required: descriptor.required,
    }),
  ),
  meta: {
    resourceType: 'ResourceType',
    location: '/scim/v2/ResourceTypes/User',
  },
};
