// SPDX-License-Identifier: MIT

/** A connection-owned SCIM Group resource, as the plugin reads it. */
export interface SCIMGroup {
  id: string;
  connectionId: string;
  provisioningDomainId: string;
  displayName: string;
  /** The lowercased displayName, unique per connection. */
  displayNameKey: string;
  externalId: string | null;
  revision: number;
  orderKey: string;
  createdAt: Date;
  updatedAt: Date;
}

/** A SCIM Group row as stored. */
export interface SCIMGroupRow {
  id: string;
  connection_id: string;
  provisioning_domain_id: string;
  display_name: string;
  display_name_key: string;
  external_id: string | null;
  revision: number;
  order_key: string;
  created_at: string;
  updated_at: string;
}

export function toSCIMGroup(row: SCIMGroupRow): SCIMGroup {
  return {
    id: row.id,
    connectionId: row.connection_id,
    provisioningDomainId: row.provisioning_domain_id,
    displayName: row.display_name,
    displayNameKey: row.display_name_key,
    externalId: row.external_id,
    revision: row.revision,
    orderKey: row.order_key,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}
