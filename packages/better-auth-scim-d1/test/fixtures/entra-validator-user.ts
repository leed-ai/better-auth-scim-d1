// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-active-normalization.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.

/**
 * The exact POST /Users payload shape Microsoft's SCIM Validator sends: every multi-valued `primary`
 * and `active` encoded as a string Boolean, and the Enterprise User `manager` as a bare string.
 */
export const ENTRA_VALIDATOR_STRING_PRIMARY_USER = {
  schemas: [
    'urn:ietf:params:scim:schemas:core:2.0:User',
    'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User',
  ],
  userName: 'validator-primary@example.com',
  displayName: 'Validator Primary User',
  active: 'true',
  emails: [{ value: 'validator-primary@example.com', type: 'work', primary: 'true' }],
  addresses: [{ formatted: '1 Infinite Loop, Cupertino, CA', type: 'work', primary: 'true' }],
  roles: [{ value: 'engineer', primary: 'true' }],
  'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': { manager: 'validator-manager-id' },
};
