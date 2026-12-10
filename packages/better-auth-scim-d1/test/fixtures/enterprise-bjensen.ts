// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-enterprise-user.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { BASE_URL } from '../support/auth.ts';

const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

/** The RFC 7643 Enterprise User example (Babs Jensen) as a Microsoft-style provider sends it. */
export const ENTERPRISE_BJENSEN = {
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', ENTERPRISE],
  userName: 'bjensen@example.com',
  externalId: '701984',
  name: {
    formatted: 'Ms. Barbara Jane Jensen III',
    familyName: 'Jensen',
    givenName: 'Barbara',
    middleName: 'Jane',
    honorificPrefix: 'Ms.',
    honorificSuffix: 'III',
  },
  displayName: 'Babs Jensen',
  title: 'Tour Guide',
  userType: 'Employee',
  preferredLanguage: 'en-US',
  locale: 'en-US',
  timezone: 'America/Los_Angeles',
  active: true,
  emails: [{ value: 'bjensen@example.com', type: 'work', primary: true }],
  phoneNumbers: [{ value: '+1-555-555-8377', type: 'work', primary: true }],
  addresses: [
    {
      formatted: '100 Universal City Plaza\nHollywood, CA 91608 USA',
      streetAddress: '100 Universal City Plaza',
      locality: 'Hollywood',
      region: 'CA',
      postalCode: '91608',
      country: 'USA',
      type: 'work',
      primary: true,
    },
  ],
  roles: [{ value: 'Tour Guide', primary: true }],
  entitlements: [{ value: 'Universal Studios', primary: true }],
  [ENTERPRISE]: {
    employeeNumber: '701984',
    costCenter: '4130',
    organization: 'Universal Studios',
    division: 'Theme Park',
    department: 'Tour Operations',
    manager: [
      {
        value: '26118915',
        $ref: `${BASE_URL}/api/auth/scim/v2/Users/26118915`,
        displayName: 'John Smith',
      },
    ],
  },
};

export const BJENSEN_MANAGER_REF = `${BASE_URL}/api/auth/scim/v2/Users/26118915`;
