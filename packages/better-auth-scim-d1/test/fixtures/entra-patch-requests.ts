// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-entra-conformance.test.ts, scim-enterprise-user.test.ts, scim-groups-v2.test.ts and scim-user-patch.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.

/**
 * PATCH request bodies in the exact shapes Microsoft Entra ID's provisioning service sends, as
 * documented in "Use SCIM to provision users and groups" and captured from its traffic:
 * https://learn.microsoft.com/en-us/entra/identity/app-provisioning/use-scim-to-provision-users-and-groups
 *
 * Bodies that name a SCIM resource take its id as an argument, since the service provider assigns
 * ids; everything else is kept exactly as Entra sends it.
 */

const PATCH_OP = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

/** "Update user [Multi-valued properties]": capitalized ops, a type-filtered email path and a sub-attribute. */
export const ENTRA_UPDATE_USER_MULTI_VALUED = {
  schemas: [PATCH_OP],
  Operations: [
    { op: 'Replace', path: 'emails[type eq "work"].value', value: 'updatedEmail@microsoft.com' },
    { op: 'Replace', path: 'name.familyName', value: 'updatedFamilyName' },
  ],
};

/** "Update user [Single-valued properties]". */
export const ENTRA_UPDATE_USER_SINGLE_VALUED = {
  schemas: [PATCH_OP],
  Operations: [
    { op: 'Replace', path: 'userName', value: '5b50642d-79fc-4410-9e90-4c077cdd1a59@testuser.com' },
  ],
};

/** "Disable user", as the documented Boolean. */
export const ENTRA_DISABLE_USER = {
  Operations: [{ op: 'Replace', path: 'active', value: false }],
  schemas: [PATCH_OP],
};

/** Entra's legacy deprovisioning form: `active` sent as the string "False". */
export const ENTRA_DISABLE_USER_STRING_BOOLEAN = {
  schemas: [PATCH_OP],
  Operations: [{ op: 'Replace', path: 'active', value: 'False' }],
};

/** Entra's legacy reprovisioning form: `active` sent as the string "True". */
export const ENTRA_ENABLE_USER_STRING_BOOLEAN = {
  schemas: [PATCH_OP],
  Operations: [{ op: 'Replace', path: 'active', value: 'True' }],
};

/** The captured pathless replace with flat, dotted and URN-qualified keys alongside primary filters. */
export const ENTRA_FLAT_KEY_REPLACE = {
  schemas: [PATCH_OP],
  Operations: [
    { op: 'replace', path: 'emails[primary eq true].value', value: 'flat-key-replaced@example.com' },
    { op: 'replace', path: 'phoneNumbers[primary eq true].value', value: '+1-555-0199' },
    { op: 'replace', path: 'roles[primary eq true].value', value: 'senior-engineer' },
    { op: 'replace', path: 'entitlements[primary eq true].value', value: 'vpn-admin' },
    {
      op: 'replace',
      value: {
        displayName: 'Flat Key Replace',
        'name.formatted': 'Replaced',
        'name.givenName': 'First',
        [`${ENTERPRISE}:employeeNumber`]: '99999',
      },
    },
  ],
};

/** "Update Group [Add Members]": a value list with Entra's null `$ref`. */
export function entraAddMembers(memberId: string) {
  return {
    schemas: [PATCH_OP],
    Operations: [{ op: 'Add', path: 'members', value: [{ $ref: null, value: memberId }] }],
  };
}

/** "Update Group [Remove Members]": the value-list form. */
export function entraRemoveMembers(memberId: string) {
  return {
    schemas: [PATCH_OP],
    Operations: [{ op: 'Remove', path: 'members', value: [{ $ref: null, value: memberId }] }],
  };
}

/** Member removal through a value filter path, which Entra sends for single-member removals. */
export function entraRemoveMemberByFilter(memberId: string) {
  return {
    schemas: [PATCH_OP],
    Operations: [{ op: 'Remove', path: `members[value eq "${memberId}"]` }],
  };
}

/** "Update Group [Non-member attributes]". */
export const ENTRA_UPDATE_GROUP_DISPLAY_NAME = {
  schemas: [PATCH_OP],
  Operations: [
    { op: 'Replace', path: 'displayName', value: '1879db59-3bdf-4490-ad68-ab880a269474updatedDisplayName' },
  ],
};

/** The captured array-wrapped Group Replace Attributes PATCH. */
export const ENTRA_ARRAY_WRAPPED_GROUP_REPLACE = {
  schemas: [PATCH_OP],
  Operations: [
    { op: 'Replace', path: 'displayName', value: ['Platform'] },
    { op: 'Replace', path: 'externalId', value: ['directory-platform'] },
  ],
};

/** The empty PATCH Entra sends when nothing it maps changed. */
export const ENTRA_EMPTY_PATCH = { schemas: [PATCH_OP], Operations: [] };
