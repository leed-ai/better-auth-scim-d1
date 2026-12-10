// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-schemas.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import * as z from 'zod';
import { createSCIMEmailTupleKey } from './user-email.ts';
import {
  SCIM_MAX_MULTI_VALUE_COUNT,
  SCIM_MAX_SERIALIZED_USER_ATTRIBUTES_LENGTH,
  SCIM_MAX_STRUCTURED_VALUE_COUNT,
  hasUniqueSCIMDefinedTypes,
  primaryRefinement,
  scimAddressSchema,
  scimCanonicalEmailSchema,
  scimCanonicalNameSchema,
  scimEmailSchema,
  scimEmailValueSchema,
  scimEntitlementSchema,
  scimLongStringSchema,
  scimNameSchema,
  scimPhoneNumberSchema,
  scimRoleSchema,
  scimSingleValueScalar,
  scimStringSchema,
} from './user-schema-values.ts';
import {
  SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR,
  SCIM_USER_SCHEMA_DESCRIPTORS,
  supportedUserSchemaIds,
} from './user-schema-discovery.ts';

const scimUserSchemasSchema = z
  .array(z.string())
  .min(1)
  .max(SCIM_USER_SCHEMA_DESCRIPTORS.length)
  .superRefine((schemas, context) => {
    for (const schema of schemas) {
      if (!supportedUserSchemaIds.has(schema)) {
        context.addIssue({
          code: 'custom',
          message: `Unsupported SCIM User schema ${schema}`,
        });
      }
      if (schemas.indexOf(schema) !== schemas.lastIndexOf(schema)) {
        context.addIssue({
          code: 'custom',
          message: `SCIM User schema ${schema} must not be duplicated`,
        });
      }
    }
    for (const descriptor of SCIM_USER_SCHEMA_DESCRIPTORS) {
      if (descriptor.required && !schemas.includes(descriptor.id)) {
        context.addIssue({
          code: 'custom',
          message: `schemas must contain ${descriptor.id}`,
        });
      }
    }
  })
  .transform((schemas) =>
    SCIM_USER_SCHEMA_DESCRIPTORS.filter((descriptor) => schemas.includes(descriptor.id)).map(
      (descriptor) => descriptor.id,
    ),
  );

function validateEnterpriseDeclaration(
  user: {
    schemas: readonly string[];
    enterprise?: unknown;
  },
  context: z.RefinementCtx,
): void {
  if (user.enterprise !== undefined && !user.schemas.includes(SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.id)) {
    context.addIssue({
      code: 'custom',
      path: ['schemas'],
      message: `The Enterprise User extension requires ${SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.id} in schemas`,
    });
  }
}

export const APIUserSchema = z
  .object({
    schemas: scimUserSchemasSchema,
    userName: z.string().trim().min(1).max(512),
    externalId: scimLongStringSchema.optional(),
    displayName: scimLongStringSchema.optional(),
    name: scimNameSchema.optional(),
    emails: z
      .array(scimEmailSchema)
      .max(SCIM_MAX_MULTI_VALUE_COUNT)
      .refine(primaryRefinement(), {
        message: 'emails cannot contain multiple primary values',
      })
      .refine((emails) => new Set(emails.map(createSCIMEmailTupleKey)).size === emails.length, {
        message: 'emails cannot contain duplicate type and value pairs',
      })
      .refine(hasUniqueSCIMDefinedTypes, {
        message: 'emails cannot contain duplicate defined types',
      })
      .optional(),
    title: scimSingleValueScalar(scimLongStringSchema).optional(),
    userType: scimSingleValueScalar(scimStringSchema).optional(),
    preferredLanguage: scimSingleValueScalar(scimStringSchema).optional(),
    locale: scimSingleValueScalar(scimStringSchema).optional(),
    timezone: scimSingleValueScalar(scimStringSchema).optional(),
    phoneNumbers: z
      .array(scimPhoneNumberSchema)
      .max(SCIM_MAX_STRUCTURED_VALUE_COUNT)
      .refine(primaryRefinement(), {
        message: 'phoneNumbers cannot contain multiple primary values',
      })
      .refine(hasUniqueSCIMDefinedTypes, {
        message: 'phoneNumbers cannot contain duplicate defined types',
      })
      .optional(),
    addresses: z
      .array(scimAddressSchema)
      .max(SCIM_MAX_STRUCTURED_VALUE_COUNT)
      .refine(primaryRefinement(), {
        message: 'addresses cannot contain multiple primary values',
      })
      .refine(hasUniqueSCIMDefinedTypes, {
        message: 'addresses cannot contain duplicate defined types',
      })
      .optional(),
    roles: z
      .array(scimRoleSchema)
      .max(SCIM_MAX_STRUCTURED_VALUE_COUNT)
      .refine(primaryRefinement(), {
        message: 'roles cannot contain multiple primary values',
      })
      .refine(hasUniqueSCIMDefinedTypes, {
        message: 'roles cannot contain duplicate defined types',
      })
      .optional(),
    entitlements: z
      .array(scimEntitlementSchema)
      .max(SCIM_MAX_STRUCTURED_VALUE_COUNT)
      .refine(primaryRefinement(), {
        message: 'entitlements cannot contain multiple primary values',
      })
      .refine(hasUniqueSCIMDefinedTypes, {
        message: 'entitlements cannot contain duplicate defined types',
      })
      .optional(),
    active: z.boolean().optional(),
    [SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.id]:
      SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.inputSchema.optional(),
  })
  .superRefine((user, context) => {
    if (
      (user.emails === undefined || user.emails.length === 0) &&
      !scimEmailValueSchema.safeParse(user.userName).success
    ) {
      context.addIssue({
        code: 'custom',
        path: ['emails'],
        message: 'emails must contain an email when userName is not an email address',
      });
    }
    validateEnterpriseDeclaration(
      {
        schemas: user.schemas,
        enterprise: user[SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.id],
      },
      context,
    );
    if (JSON.stringify(user).length > SCIM_MAX_SERIALIZED_USER_ATTRIBUTES_LENGTH) {
      context.addIssue({
        code: 'custom',
        message: 'SCIM User attributes exceed the supported serialized size',
      });
    }
  });

export type APIUser = z.infer<typeof APIUserSchema>;

export const SCIMCanonicalUserAttributesSchema = z
  .object({
    schemas: scimUserSchemasSchema,
    name: scimCanonicalNameSchema,
    emails: z
      .array(scimCanonicalEmailSchema)
      .min(1)
      .max(SCIM_MAX_MULTI_VALUE_COUNT)
      .refine((emails) => emails.filter((email) => email.primary).length === 1, {
        message: 'stored emails must contain exactly one primary value',
      })
      .refine((emails) => new Set(emails.map(createSCIMEmailTupleKey)).size === emails.length, {
        message: 'stored emails must contain unique type and value pairs',
      })
      .refine(hasUniqueSCIMDefinedTypes, {
        message: 'stored emails must contain unique defined types',
      }),
    title: scimLongStringSchema.optional(),
    userType: scimStringSchema.optional(),
    preferredLanguage: scimStringSchema.optional(),
    locale: scimStringSchema.optional(),
    timezone: scimStringSchema.optional(),
    phoneNumbers: z
      .array(scimPhoneNumberSchema)
      .max(SCIM_MAX_STRUCTURED_VALUE_COUNT)
      .refine(primaryRefinement())
      .refine(hasUniqueSCIMDefinedTypes)
      .optional(),
    addresses: z
      .array(scimAddressSchema)
      .max(SCIM_MAX_STRUCTURED_VALUE_COUNT)
      .refine(primaryRefinement())
      .refine(hasUniqueSCIMDefinedTypes)
      .optional(),
    roles: z
      .array(scimRoleSchema)
      .max(SCIM_MAX_STRUCTURED_VALUE_COUNT)
      .refine(primaryRefinement())
      .refine(hasUniqueSCIMDefinedTypes)
      .optional(),
    entitlements: z
      .array(scimEntitlementSchema)
      .max(SCIM_MAX_STRUCTURED_VALUE_COUNT)
      .refine(primaryRefinement())
      .refine(hasUniqueSCIMDefinedTypes)
      .optional(),
    [SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.canonicalAttribute]:
      SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.canonicalSchema.optional(),
  })
  .superRefine(validateEnterpriseDeclaration);

export type SCIMCanonicalUserAttributes = z.infer<typeof SCIMCanonicalUserAttributesSchema>;
