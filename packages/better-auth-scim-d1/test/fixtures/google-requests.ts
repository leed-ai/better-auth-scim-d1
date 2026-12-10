// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-google-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.

/**
 * Request bodies Google Workspace and Cloud Identity automated provisioning sends, limited to what
 * Google's admin documentation describes: a user created active, a suspension as a pathless replace of
 * `active`, and a hard delete that may follow a suspension much later.
 * https://knowledge.workspace.google.com/admin/users/advanced/configure-amazon-web-services-user-provisioning
 */

export const GOOGLE_CREATE_ACTIVE_USER = {
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
  userName: 'deleted-from-google@example.com',
  active: true,
};

export const GOOGLE_CREATE_SUSPENDED_LATER_USER = {
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
  userName: 'delayed-deprovision@example.com',
  active: true,
};

export const GOOGLE_SUSPEND_USER = {
  schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
  Operations: [{ op: 'replace', value: { active: false } }],
};
