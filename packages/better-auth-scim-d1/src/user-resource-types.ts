// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/configuration.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
/** Components of a SCIM User's name. */
export interface SCIMName {
  formatted?: string;
  givenName?: string;
  familyName?: string;
  middleName?: string;
  honorificPrefix?: string;
  honorificSuffix?: string;
}

/** One email address supplied on a SCIM User resource. */
export interface SCIMEmail {
  value: string;
  primary?: boolean;
  type?: string;
}

/** A normalized name supplied to application-owned SCIM integrations. */
export interface SCIMCanonicalName {
  formatted: string;
  givenName?: string;
  familyName?: string;
  middleName?: string;
  honorificPrefix?: string;
  honorificSuffix?: string;
}

/** A normalized email supplied to application-owned SCIM integrations. */
export interface SCIMCanonicalEmail {
  value: string;
  primary: boolean;
  type?: string;
}

/** A normalized phone number supplied on a SCIM User resource. */
export interface SCIMCanonicalPhoneNumber {
  value: string;
  type?: string;
  primary?: boolean;
}

/** A normalized postal address supplied on a SCIM User resource. */
export interface SCIMCanonicalAddress {
  formatted?: string;
  streetAddress?: string;
  locality?: string;
  region?: string;
  postalCode?: string;
  country?: string;
  type?: string;
  primary?: boolean;
}

/** A normalized role supplied on a SCIM User resource. */
export interface SCIMCanonicalRole {
  value: string;
  display?: string;
  type?: string;
  primary?: boolean;
}

/** A normalized entitlement supplied on a SCIM User resource. */
export interface SCIMCanonicalEntitlement {
  value: string;
  display?: string;
  type?: string;
  primary?: boolean;
}

/** A manager reference containing an identifier, resource URI, or both. */
export type SCIMCanonicalManager = { value: string; $ref?: string } | { value?: string; $ref: string };

/** Supported attributes from the standard Enterprise User extension. */
export interface SCIMEnterpriseUser {
  employeeNumber?: string;
  costCenter?: string;
  organization?: string;
  division?: string;
  department?: string;
  manager?: SCIMCanonicalManager;
}

/** The normalized SCIM User supplied to application-owned integrations. */
export interface SCIMCanonicalUser {
  schemas: readonly string[];
  externalId?: string;
  userName: string;
  primaryEmail: string;
  displayName: string;
  name: SCIMCanonicalName;
  emails: readonly SCIMCanonicalEmail[];
  title?: string;
  userType?: string;
  preferredLanguage?: string;
  locale?: string;
  timezone?: string;
  phoneNumbers?: readonly SCIMCanonicalPhoneNumber[];
  addresses?: readonly SCIMCanonicalAddress[];
  roles?: readonly SCIMCanonicalRole[];
  entitlements?: readonly SCIMCanonicalEntitlement[];
  enterprise?: SCIMEnterpriseUser;
  active: boolean;
}
