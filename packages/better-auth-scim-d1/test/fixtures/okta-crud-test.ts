// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-okta-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.

/**
 * Request bodies Okta sends during its SCIM 2.0 CRUD test and when a deactivated user is reassigned.
 * @see https://developer.okta.com/standards/SCIM/SCIMFiles/Okta-SCIM-20-CRUD-Test.json
 */
const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

export const OKTA_CRUD_USER_NAME = 'riley.okta.test@atko.com';

/** Okta always includes an unsolicited `password` placeholder on create, even with password sync off. */
export const OKTA_CRUD_CREATE_USER = {
  schemas: [SCIM_USER_SCHEMA],
  userName: OKTA_CRUD_USER_NAME,
  name: { givenName: 'Riley', familyName: 'Okta' },
  emails: [{ value: OKTA_CRUD_USER_NAME, type: 'work', primary: true }],
  displayName: 'Riley Okta',
  title: 'Engineer',
  phoneNumbers: [{ value: '415.123.4567' }],
  password: 'N3verSt0red!',
  active: true,
};

/** Okta's documented pathless deactivation. */
export const OKTA_DEACTIVATE_PATCH = {
  schemas: [SCIM_PATCH_SCHEMA],
  Operations: [{ op: 'replace', value: { active: false } }],
};

/** Okta's documented pathless reactivation. */
export const OKTA_REACTIVATE_PATCH = {
  schemas: [SCIM_PATCH_SCHEMA],
  Operations: [{ op: 'replace', value: { active: true } }],
};

/** The Okta user id, sent as externalId on every create for the same Okta user. */
export const OKTA_REASSIGNED_EXTERNAL_ID = '00ujl29u0le5T6Aj10h7';

export const OKTA_REASSIGNMENT_FIRST_CREATE = {
  schemas: [SCIM_USER_SCHEMA],
  externalId: OKTA_REASSIGNED_EXTERNAL_ID,
  userName: 'casey.before@atko.com',
  emails: [{ value: 'casey.before@atko.com', primary: true }],
  active: true,
};

/** After reassignment Okta finds no User under the changed userName and POSTs again with the same externalId. */
export const OKTA_REASSIGNMENT_RECREATE = {
  schemas: [SCIM_USER_SCHEMA],
  externalId: OKTA_REASSIGNED_EXTERNAL_ID,
  userName: 'casey.after@atko.com',
  emails: [{ value: 'casey.after@atko.com', primary: true }],
  active: true,
};

export const OKTA_REASSIGNMENT_DUPLICATE = {
  schemas: [SCIM_USER_SCHEMA],
  externalId: OKTA_REASSIGNED_EXTERNAL_ID,
  userName: 'casey.duplicate@atko.com',
  active: true,
};
