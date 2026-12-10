// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/user-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { generateId } from '@better-auth/core/utils/id';

import type { SCIMAttributeProjection, SCIMCollectionQueryInput } from './collection-query-types.ts';
import { parseSCIMAttributeProjection } from './collection-query.ts';
import type { SCIMConnection } from './configuration.ts';
import { createSCIMOrderKey } from './resource-key.ts';
import type { SCIMFilterColumn } from './scim-filter-sql.ts';
import type { SCIMUserFilterAttribute } from './scim-filter.ts';
import { createSCIMError } from './scim-error.ts';
import { getResourceURL } from './scim-metadata.ts';
import type { SCIMUser } from './scim-user-record.ts';
import { readSCIMUserAttributes, serializeSCIMUserAttributes } from './user-attributes.ts';
import { createSCIMEmailValueIndex } from './user-profile.ts';
import type { SCIMCanonicalEmail } from './user-resource-types.ts';
import { SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR } from './user-schema-discovery.ts';
import type { SCIMCanonicalUserAttributes } from './user-schemas.ts';

/** How each filterable User attribute is stored. */
export const SCIM_USER_FILTER_COLUMNS: Readonly<Record<SCIMUserFilterAttribute, SCIMFilterColumn>> = {
  id: { sql: 'id', storage: 'exact' },
  userName: { sql: 'user_name_key', storage: 'lowercase' },
  externalId: { sql: 'external_id', storage: 'exact' },
  displayName: { sql: 'display_name_key', storage: 'lowercase' },
  'emails.value': { sql: 'email_values', storage: 'email-index' },
  'emails.work.value': { sql: 'work_email_values', storage: 'email-index' },
};

export function requireUserAttributeProjection(input: SCIMCollectionQueryInput): SCIMAttributeProjection {
  const projection = parseSCIMAttributeProjection('User', input);
  if (!projection.ok) {
    throw createSCIMError('BAD_REQUEST', {
      detail: projection.error.detail,
      scimType: projection.error.scimType,
    });
  }
  return projection.value;
}

export function userNotFound(): never {
  throw createSCIMError('NOT_FOUND', { detail: 'SCIM User not found' });
}

/** The complete SCIM User resource for a stored User. */
export function createUserResource(baseURL: string, scimUser: SCIMUser) {
  const { [SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.canonicalAttribute]: enterprise, ...attributes } =
    readSCIMUserAttributes(scimUser);
  return {
    ...attributes,
    id: scimUser.id,
    ...(scimUser.externalId ? { externalId: scimUser.externalId } : {}),
    userName: scimUser.userName,
    displayName: scimUser.displayName,
    active: scimUser.active,
    ...(enterprise ? { [SCIM_ENTERPRISE_USER_SCHEMA_DESCRIPTOR.responseAttribute]: enterprise } : {}),
    meta: {
      resourceType: 'User',
      created: scimUser.createdAt,
      lastModified: scimUser.updatedAt,
      location: getResourceURL(`/scim/v2/Users/${encodeURIComponent(scimUser.id)}`, baseURL),
    },
  };
}

/** The writable state of a User, as a create, replace or patch decides it. */
export interface SCIMUserState {
  readonly userName: string;
  readonly externalId: string | undefined;
  readonly primaryEmail: string;
  readonly emails: readonly SCIMCanonicalEmail[];
  readonly displayName: string;
  readonly attributes: SCIMCanonicalUserAttributes;
  readonly active: boolean;
}

/** The stored User a state change produces: `current` keeps its identity, or a new User is minted. */
export function applySCIMUserState(
  state: SCIMUserState,
  at: Date,
  current: SCIMUser | { readonly connection: SCIMConnection; readonly userId: string },
): SCIMUser {
  const identity =
    'id' in current
      ? current
      : {
          id: generateId(32),
          connectionId: current.connection.id,
          provisioningDomainId: current.connection.provisioningDomainId,
          userId: current.userId,
          orderKey: createSCIMOrderKey(at),
          createdAt: at,
        };
  return {
    id: identity.id,
    connectionId: identity.connectionId,
    provisioningDomainId: identity.provisioningDomainId,
    userId: identity.userId,
    orderKey: identity.orderKey,
    createdAt: identity.createdAt,
    userName: state.userName,
    userNameKey: state.userName.toLowerCase(),
    externalId: state.externalId ?? null,
    primaryEmail: state.primaryEmail,
    emailValues: createSCIMEmailValueIndex(state.emails),
    workEmailValues: createSCIMEmailValueIndex(state.emails, 'work'),
    displayName: state.displayName,
    displayNameKey: state.displayName.toLowerCase(),
    serializedAttributes: serializeSCIMUserAttributes(state.attributes),
    active: state.active,
    updatedAt: at,
  };
}
