// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-schemas.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import * as z from 'zod';

export const SCIM_SCHEMA_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Schema';
export const SCIM_RESOURCE_TYPE_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:ResourceType';

/** Standard SCIM core User schema URI. */
export const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';

/** Standard SCIM Enterprise User extension schema URI. */
export const SCIM_ENTERPRISE_USER_SCHEMA = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

/** Maximum serialized size of one canonical SCIM User attribute payload. */
export const SCIM_MAX_SERIALIZED_USER_ATTRIBUTES_LENGTH = 65_535;

export const SCIM_MAX_MULTI_VALUE_COUNT = 20;
export const SCIM_MAX_STRUCTURED_VALUE_COUNT = 10;
export const scimStringSchema = z.string().trim().min(1).max(256);
export const scimLongStringSchema = z.string().trim().min(1).max(1_024);
export const scimReferenceSchema = z.string().trim().min(1).max(2_048);
export const scimEmailValueSchema = z.email().max(254);

/**
 * Unwrap a single-element array before validation. Microsoft Entra sometimes
 * wraps a single-valued attribute's PATCH replace value in an array.
 */
export function scimSingleValueScalar<Schema extends z.ZodType>(schema: Schema) {
  return z.preprocess((value) => (Array.isArray(value) && value.length === 1 ? value[0] : value), schema);
}

export function atMostOnePrimary(values: readonly { primary?: boolean }[]): boolean {
  return values.filter((value) => value.primary).length <= 1;
}

export function primaryRefinement() {
  return (values: readonly { primary?: boolean }[]) => atMostOnePrimary(values);
}

/**
 * Whether every defined complex-value type occurs at most once,
 * case-insensitively. Untyped values do not participate in this constraint.
 */
export function hasUniqueSCIMDefinedTypes(values: readonly { type?: string }[]): boolean {
  const definedTypes = values.flatMap((value) =>
    value.type === undefined ? [] : [value.type.trim().toLowerCase()],
  );
  return new Set(definedTypes).size === definedTypes.length;
}

export interface SCIMDiscoveryAttribute {
  name: string;
  subAttributes?: readonly SCIMDiscoveryAttribute[];
  [key: string]: unknown;
}

export const scimNameSchema = z.object({
  formatted: scimLongStringSchema.optional(),
  givenName: scimStringSchema.optional(),
  familyName: scimStringSchema.optional(),
  middleName: scimStringSchema.optional(),
  honorificPrefix: scimStringSchema.optional(),
  honorificSuffix: scimStringSchema.optional(),
});

export const scimCanonicalNameSchema = scimNameSchema.extend({
  formatted: scimLongStringSchema,
});

export const scimEmailSchema = z.object({
  value: scimEmailValueSchema,
  primary: z.boolean().optional(),
  type: scimStringSchema.transform((type) => type.toLowerCase()).optional(),
});

export const scimCanonicalEmailSchema = scimEmailSchema.extend({
  primary: z.boolean(),
});

export const scimPhoneNumberSchema = z.object({
  value: scimLongStringSchema,
  type: scimStringSchema.transform((type) => type.toLowerCase()).optional(),
  primary: z.boolean().optional(),
});

export const scimAddressSchema = z
  .object({
    formatted: scimLongStringSchema.optional(),
    streetAddress: scimLongStringSchema.optional(),
    locality: scimStringSchema.optional(),
    region: scimStringSchema.optional(),
    postalCode: scimStringSchema.optional(),
    country: scimStringSchema.optional(),
    type: scimStringSchema.transform((type) => type.toLowerCase()).optional(),
    primary: z.boolean().optional(),
  })
  .refine(
    (address) =>
      Object.entries(address).some(
        ([attribute, value]) => attribute !== 'primary' && attribute !== 'type' && value !== undefined,
      ),
    { message: 'addresses must contain at least one address value' },
  );

export const scimRoleSchema = z.object({
  value: scimLongStringSchema,
  display: scimLongStringSchema.optional(),
  type: scimStringSchema.transform((type) => type.toLowerCase()).optional(),
  primary: z.boolean().optional(),
});

export const scimEntitlementSchema = scimRoleSchema;

export const scimCanonicalManagerSchema = z
  .object({
    value: scimStringSchema.optional(),
    $ref: scimReferenceSchema.optional(),
  })
  .refine((manager) => manager.value !== undefined || manager.$ref !== undefined, {
    message: 'manager must contain value or $ref',
  })
  .transform((manager) => {
    if (manager.value !== undefined) {
      return {
        value: manager.value,
        ...(manager.$ref === undefined ? {} : { $ref: manager.$ref }),
      };
    }
    if (manager.$ref !== undefined) return { $ref: manager.$ref };
    throw new Error('Validated manager is missing value and $ref');
  });

export const scimManagerInputObjectSchema = z.object({
  value: scimStringSchema.optional(),
  $ref: scimReferenceSchema.optional(),
  displayName: scimLongStringSchema.optional(),
});

export const scimManagerInputSchema = z
  .union([scimStringSchema, scimManagerInputObjectSchema, z.array(scimManagerInputObjectSchema).length(1)])
  .transform((manager) => {
    if (typeof manager === 'string') return { value: manager };
    const candidate = Array.isArray(manager) ? manager[0] : manager;
    if (!candidate) return undefined;
    const { value, $ref } = candidate;
    if (value !== undefined) {
      return { value, ...($ref === undefined ? {} : { $ref }) };
    }
    if ($ref !== undefined) return { $ref };
    return undefined;
  });

export const scimEnterpriseUserAttributeShape = {
  employeeNumber: scimSingleValueScalar(scimStringSchema).optional(),
  costCenter: scimSingleValueScalar(scimStringSchema).optional(),
  organization: scimSingleValueScalar(scimLongStringSchema).optional(),
  division: scimSingleValueScalar(scimLongStringSchema).optional(),
  department: scimSingleValueScalar(scimLongStringSchema).optional(),
};

export const SCIMEnterpriseUserInputSchema = z
  .object({
    ...scimEnterpriseUserAttributeShape,
    manager: scimManagerInputSchema.optional(),
  })
  .transform(({ manager, ...enterprise }) => ({
    ...enterprise,
    ...(manager === undefined ? {} : { manager }),
  }));

export const SCIMEnterpriseUserCanonicalSchema = z.object({
  ...scimEnterpriseUserAttributeShape,
  manager: scimCanonicalManagerSchema.optional(),
});
