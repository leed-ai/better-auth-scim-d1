// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-okta-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.

/**
 * Request bodies of Okta's SCIM 2.0 SPEC test, as Okta sends them.
 * @see https://developer.okta.com/standards/SCIM/SCIMFiles/Okta-SCIM-20-SPEC-Test.json
 */
const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';

export const OKTA_SEEDED_USER_NAME = 'morgan.chen@example.com';
export const OKTA_RANDOM_USERNAME = 'jordan.rivera@example.com';
export const OKTA_RANDOM_USERNAME_CAPS = OKTA_RANDOM_USERNAME.toUpperCase();
export const OKTA_RANDOM_GIVEN_NAME = 'Jordan';
export const OKTA_RANDOM_FAMILY_NAME = 'Rivera';
export const OKTA_RANDOM_EMAIL = 'jordan.rivera.primary@example.com';

/** Okta's profile sourcing: the store holds one User before the suite runs. */
export const OKTA_SEED_USER = {
  schemas: [SCIM_USER_SCHEMA],
  userName: OKTA_SEEDED_USER_NAME,
  name: { givenName: 'Morgan', familyName: 'Chen' },
  emails: [{ value: OKTA_SEEDED_USER_NAME, type: 'work', primary: true }],
  displayName: 'Morgan Chen',
  active: true,
};

/** R6: Create Okta user with realistic values. */
export const OKTA_CREATE_USER = {
  schemas: [SCIM_USER_SCHEMA],
  userName: OKTA_RANDOM_USERNAME,
  name: { givenName: OKTA_RANDOM_GIVEN_NAME, familyName: OKTA_RANDOM_FAMILY_NAME },
  emails: [{ primary: true, value: OKTA_RANDOM_EMAIL, type: 'work' }],
  displayName: `${OKTA_RANDOM_GIVEN_NAME} ${OKTA_RANDOM_FAMILY_NAME}`,
  active: true,
};

/**
 * R8: Expect failure when recreating user with same values. Okta's own quirk: the email value is the
 * userName, not R6's email; the conflict it must trigger is on userName.
 */
export const OKTA_RECREATE_USER = {
  schemas: [SCIM_USER_SCHEMA],
  userName: OKTA_RANDOM_USERNAME,
  name: { givenName: OKTA_RANDOM_GIVEN_NAME, familyName: OKTA_RANDOM_FAMILY_NAME },
  emails: [{ primary: true, value: OKTA_RANDOM_USERNAME, type: 'work' }],
  displayName: `${OKTA_RANDOM_GIVEN_NAME} ${OKTA_RANDOM_FAMILY_NAME}`,
  active: true,
};
