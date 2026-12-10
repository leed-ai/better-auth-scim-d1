// SPDX-License-Identifier: MIT

/** A connection-owned SCIM User resource linked to a Better Auth user, as the plugin reads it. */
export interface SCIMUser {
  id: string;
  connectionId: string;
  provisioningDomainId: string;
  userId: string;
  userName: string;
  /** The lowercased userName, unique per connection. */
  userNameKey: string;
  primaryEmail: string;
  /** Every email value as `|token|` segments, for `emails.value` filters. */
  emailValues: string;
  /** The work email values as `|token|` segments, for `emails[type eq "work"].value` filters. */
  workEmailValues: string;
  displayName: string;
  /** The lowercased displayName, for case-insensitive filters. */
  displayNameKey: string;
  /** The complete canonical attribute payload, as JSON. */
  serializedAttributes: string;
  externalId: string | null;
  active: boolean;
  orderKey: string;
  createdAt: Date;
  updatedAt: Date;
}

/** A SCIM User row as stored. */
export interface SCIMUserRow {
  id: string;
  connection_id: string;
  provisioning_domain_id: string;
  user_id: string;
  user_name: string;
  user_name_key: string;
  external_id: string | null;
  primary_email: string;
  email_values: string;
  work_email_values: string;
  display_name: string;
  display_name_key: string;
  attributes: string;
  active: number;
  order_key: string;
  created_at: string;
  updated_at: string;
}

export function toSCIMUser(row: SCIMUserRow): SCIMUser {
  return {
    id: row.id,
    connectionId: row.connection_id,
    provisioningDomainId: row.provisioning_domain_id,
    userId: row.user_id,
    userName: row.user_name,
    userNameKey: row.user_name_key,
    primaryEmail: row.primary_email,
    emailValues: row.email_values,
    workEmailValues: row.work_email_values,
    displayName: row.display_name,
    displayNameKey: row.display_name_key,
    serializedAttributes: row.attributes,
    externalId: row.external_id,
    active: row.active === 1,
    orderKey: row.order_key,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}
