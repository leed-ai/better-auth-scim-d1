// SPDX-License-Identifier: MIT

/** The D1 tables the plugin owns, by role. */
export interface SCIMD1TableNames {
  /** Every connection that has been used, with the provisioning domain it is bound to and its lifecycle. */
  readonly connection: string;
  /** Connections created through the managed connection catalog. */
  readonly managedConnection: string;
  /** Bearer credentials of managed connections, stored as HMAC digests. */
  readonly managedCredential: string;
  /** The audit trail of managed connection changes. */
  readonly managedConnectionEvent: string;
  /** One row per linked Better Auth user: its revision and the source that manages its profile. */
  readonly subject: string;
  /** SCIM User resources, one per connection and Better Auth user. */
  readonly user: string;
  /** externalId links kept after a SCIM User is deleted, so a re-create relinks the same user. */
  readonly identityTombstone: string;
  /** SCIM Group resources. */
  readonly group: string;
  /** Direct Group-to-User memberships. */
  readonly groupMember: string;
  /** Role grants mapped from Group memberships, with the Group they came from. */
  readonly projectionGrant: string;
  /** Assertions a request's batch checks before it writes; always empty between requests. */
  readonly requestGuard: string;
  /** Better Auth users whose projection a request left to be recomputed later, per provisioning domain. */
  readonly projectionPending: string;
}

/** The table names the shipped migration creates. */
export const DEFAULT_SCIM_D1_TABLE_NAMES: SCIMD1TableNames = {
  connection: 'scim_connection',
  managedConnection: 'scim_managed_connection',
  managedCredential: 'scim_managed_credential',
  managedConnectionEvent: 'scim_managed_connection_event',
  subject: 'scim_subject',
  user: 'scim_user',
  identityTombstone: 'scim_identity_tombstone',
  group: 'scim_group',
  groupMember: 'scim_group_member',
  projectionGrant: 'scim_projection_grant',
  requestGuard: 'scim_request_guard',
  projectionPending: 'scim_projection_pending',
};

const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** Fills in the default for every table name not given, and rejects names that are not plain identifiers. */
export function resolveSCIMD1TableNames(overrides: Partial<SCIMD1TableNames> = {}): SCIMD1TableNames {
  const names: SCIMD1TableNames = { ...DEFAULT_SCIM_D1_TABLE_NAMES, ...overrides };
  const seen = new Set<string>();
  for (const [role, name] of Object.entries(names)) {
    if (typeof name !== 'string' || !TABLE_NAME.test(name)) {
      throw new TypeError(
        `SCIM D1 table name for ${role} must be a plain SQL identifier, got ${String(name)}`,
      );
    }
    if (seen.has(name.toLowerCase())) throw new TypeError(`SCIM D1 table name ${name} is used twice`);
    seen.add(name.toLowerCase());
  }
  return names;
}

/** Quotes an SQL identifier for SQLite. */
export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
