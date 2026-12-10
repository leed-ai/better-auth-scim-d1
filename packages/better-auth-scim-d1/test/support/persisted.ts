// SPDX-License-Identifier: MIT
import { testDatabase } from './database.ts';

/**
 * The plugin's rows as camelCase records, named like upstream's models, so ported assertions about
 * stored state read the same. Booleans are booleans and timestamps are Dates.
 */
export interface PersistedSCIMUser {
  id: string;
  connectionId: string;
  provisioningDomainId: string;
  userId: string;
  userName: string;
  externalId: string | null;
  primaryEmail: string;
  displayName: string;
  active: boolean;
  serializedAttributes: string;
  createdAt: Date;
  updatedAt: Date;
}

const camel = (name: string) => name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

function toRecord(row: Record<string, unknown>, booleans: readonly string[], dates: readonly string[]) {
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    const name = camel(key);
    if (booleans.includes(name)) record[name] = value === 1;
    else if (dates.includes(name) && typeof value === 'string') record[name] = new Date(value);
    else record[name] = value;
  }
  return record;
}

async function select(table: string, booleans: readonly string[] = [], dates: readonly string[] = []) {
  const { results } = await testDatabase().prepare(`SELECT * FROM "${table}"`).all();
  return results.map((row) => toRecord(row, booleans, dates));
}

const text = (value: unknown) => (typeof value === 'string' ? value : String(value));

const TIMESTAMPS = ['createdAt', 'updatedAt', 'deletedAt'];

/** Reads the plugin's tables and Better Auth's user and session tables, as upstream's tests inspected them. */
export const persisted = {
  async scimUsers(): Promise<PersistedSCIMUser[]> {
    const { results } = await testDatabase().prepare('SELECT * FROM scim_user').all();
    return results.map((row) => ({
      id: text(row['id']),
      connectionId: text(row['connection_id']),
      provisioningDomainId: text(row['provisioning_domain_id']),
      userId: text(row['user_id']),
      userName: text(row['user_name']),
      externalId: typeof row['external_id'] === 'string' ? row['external_id'] : null,
      primaryEmail: text(row['primary_email']),
      displayName: text(row['display_name']),
      active: row['active'] === 1,
      serializedAttributes: text(row['attributes']),
      createdAt: new Date(text(row['created_at'])),
      updatedAt: new Date(text(row['updated_at'])),
    }));
  },
  async scimGroups() {
    return await select('scim_group', [], TIMESTAMPS);
  },
  async scimGroupMembers() {
    return await select('scim_group_member', [], TIMESTAMPS);
  },
  async scimSubjects() {
    return await select('scim_subject', [], TIMESTAMPS);
  },
  async scimTombstones() {
    return await select('scim_identity_tombstone', [], TIMESTAMPS);
  },
  async scimGrants() {
    return await select('scim_projection_grant', [], TIMESTAMPS);
  },
  async scimConnections() {
    return await select('scim_connection');
  },
  async users() {
    return await select('user', ['emailVerified'], TIMESTAMPS);
  },
  async sessions() {
    return await select('session', [], ['expiresAt', ...TIMESTAMPS]);
  },
  async guards() {
    return await select('scim_request_guard');
  },
};
