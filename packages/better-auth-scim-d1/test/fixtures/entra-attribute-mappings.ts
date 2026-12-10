// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-entra-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.

/**
 * PATCH operations Microsoft Entra ID sends for its default User attribute mappings. Entra replaces
 * a filtered multi-valued entry whether or not it exists yet, and bundles it with unrelated
 * operations; every operation in a request must apply.
 */
export const ENTRA_MAPPING_OPERATIONS = {
  bundledWorkPhone: [
    { op: 'Replace', path: 'phoneNumbers[type eq "work"].value', value: '+1-555-0100' },
    { op: 'Replace', path: 'name.familyName', value: 'King' },
  ],
  workPostalCode: [{ op: 'Replace', path: 'addresses[type eq "work"].postalCode', value: '94105' }],
  workRoleAndEntitlement: [
    { op: 'Replace', path: 'roles[type eq "work"].value', value: 'engineer' },
    { op: 'Replace', path: 'entitlements[type eq "work"].value', value: 'vpn' },
  ],
  otherEmail: [{ op: 'Replace', path: 'emails[type eq "other"].value', value: 'other-email@example.com' }],
  quotedPrimaryRole: [{ op: 'Replace', path: 'roles[primary eq "true"].value', value: 'senior-engineer' }],
  updatedWorkPhone: [{ op: 'Replace', path: 'phoneNumbers[type eq "work"].value', value: '+1-555-0199' }],
  pathlessRemove: [{ op: 'Remove', value: { displayName: 'Ada' } }],
} as const;
