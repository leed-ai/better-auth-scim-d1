// SPDX-License-Identifier: MIT
import { quoteIdentifier as q, resolveSCIMD1TableNames, type SCIMD1TableNames } from './tables.ts';

/** Options for {@link generateSCIMD1Migration}. */
export interface SCIMD1MigrationOptions {
  /** Table names to use instead of the defaults (see `DEFAULT_SCIM_D1_TABLE_NAMES`). */
  readonly tables?: Partial<SCIMD1TableNames>;
  /** Better Auth's user table and its id column, which provisioned rows reference. Defaults to `user` and `id`. */
  readonly betterAuthUser?: { readonly table?: string; readonly id?: string };
}

/** The suffix of the request guard's CHECK constraint; a failing guard names it in the error. */
export const REQUEST_GUARD_CONSTRAINT_SUFFIX = '_holds';

function idx(table: string, name: string, columns: string, unique = false): string {
  return `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${q(`${table}_${name}`)} ON ${q(table)} (${columns});`;
}

/** The first migration: the schema of 0.0.1. */
function initialStatements(t: SCIMD1TableNames, user: string): string[] {
  return [
    `CREATE TABLE ${q(t.connection)} (id TEXT PRIMARY KEY NOT NULL, provisioning_domain_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reconciling', 'complete')), revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, decommissioned_at TEXT, decommission_completed_at TEXT, decommission_cursor_user_id TEXT, decommission_reconciled_user_count INTEGER NOT NULL DEFAULT 0, decommission_batch_count INTEGER NOT NULL DEFAULT 0, decommission_lease_id TEXT, decommission_lease_expires_at TEXT);`,
    `CREATE TABLE ${q(t.managedConnection)} (id TEXT PRIMARY KEY NOT NULL, creation_request_id TEXT NOT NULL UNIQUE, provisioning_domain_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('active', 'decommissioning', 'decommissioned')), revision INTEGER NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL, decommission_started_at TEXT, decommission_started_by TEXT, decommissioned_at TEXT, decommissioned_by TEXT);`,
    idx(t.managedConnection, 'domain', 'provisioning_domain_id, created_at'),
    `CREATE TABLE ${q(t.managedCredential)} (id TEXT PRIMARY KEY NOT NULL, connection_id TEXT NOT NULL REFERENCES ${q(t.managedConnection)} (id) ON DELETE CASCADE, token_digest TEXT NOT NULL, hash_version TEXT NOT NULL, active_slot_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'revoked', 'decommissioned')), scopes TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT, revoked_by TEXT, decommissioned_at TEXT);`,
    idx(t.managedCredential, 'connection', 'connection_id, created_at'),
    `CREATE TABLE ${q(t.managedConnectionEvent)} (connection_id TEXT NOT NULL REFERENCES ${q(t.managedConnection)} (id) ON DELETE CASCADE, sequence INTEGER NOT NULL, type TEXT NOT NULL, actor_id TEXT NOT NULL, credential_id TEXT, created_at TEXT NOT NULL, PRIMARY KEY (connection_id, sequence));`,
    `CREATE TABLE ${q(t.subject)} (user_id TEXT PRIMARY KEY NOT NULL REFERENCES ${user}, profile_source_id TEXT, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`,
    `CREATE TABLE ${q(t.user)} (id TEXT PRIMARY KEY NOT NULL, connection_id TEXT NOT NULL, provisioning_domain_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES ${user}, user_name TEXT NOT NULL, user_name_key TEXT NOT NULL, external_id TEXT, primary_email TEXT NOT NULL, email_values TEXT NOT NULL, work_email_values TEXT NOT NULL, display_name TEXT NOT NULL, display_name_key TEXT NOT NULL, attributes TEXT NOT NULL, active INTEGER NOT NULL CHECK (active IN (0, 1)), order_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`,
    idx(t.user, 'connection_user_name', 'connection_id, user_name_key', true),
    idx(t.user, 'connection_external_id', 'connection_id, external_id', true),
    idx(t.user, 'connection_user', 'connection_id, user_id', true),
    idx(t.user, 'connection_order', 'connection_id, order_key'),
    idx(t.user, 'user', 'user_id'),
    idx(t.user, 'domain_user', 'provisioning_domain_id, user_id'),
    `CREATE TABLE ${q(t.identityTombstone)} (connection_id TEXT NOT NULL, external_id TEXT NOT NULL, provisioning_domain_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES ${user}, profile TEXT NOT NULL CHECK (profile IN ('manage', 'preserve')), deleted_at TEXT NOT NULL, PRIMARY KEY (connection_id, external_id));`,
    idx(t.identityTombstone, 'user', 'user_id'),
    `CREATE TABLE ${q(t.group)} (id TEXT PRIMARY KEY NOT NULL, connection_id TEXT NOT NULL, provisioning_domain_id TEXT NOT NULL, display_name TEXT NOT NULL, display_name_key TEXT NOT NULL, external_id TEXT, revision INTEGER NOT NULL DEFAULT 0, order_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`,
    idx(t.group, 'connection_display_name', 'connection_id, display_name_key', true),
    idx(t.group, 'connection_external_id', 'connection_id, external_id', true),
    idx(t.group, 'connection_order', 'connection_id, order_key'),
    `CREATE TABLE ${q(t.groupMember)} (group_id TEXT NOT NULL REFERENCES ${q(t.group)} (id) ON DELETE CASCADE, scim_user_id TEXT NOT NULL REFERENCES ${q(t.user)} (id) ON DELETE CASCADE, connection_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (group_id, scim_user_id));`,
    idx(t.groupMember, 'scim_user', 'scim_user_id'),
    `CREATE TABLE ${q(t.projectionGrant)} (scim_user_id TEXT NOT NULL REFERENCES ${q(t.user)} (id) ON DELETE CASCADE, source_kind TEXT NOT NULL, source_id TEXT NOT NULL, role TEXT NOT NULL, connection_id TEXT NOT NULL, provisioning_domain_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES ${user}, source_value TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (scim_user_id, source_kind, source_id, role));`,
    idx(t.projectionGrant, 'domain_user', 'provisioning_domain_id, user_id'),
    `CREATE TABLE ${q(t.requestGuard)} (request_id TEXT NOT NULL, sequence INTEGER NOT NULL, ok INTEGER NOT NULL, PRIMARY KEY (request_id, sequence), CONSTRAINT ${q(`${t.requestGuard}${REQUEST_GUARD_CONSTRAINT_SUFFIX}`)} CHECK (ok = 1));`,
  ];
}

/** The second migration: pending projection work left by requests that touch many users. */
function pendingProjectionStatements(t: SCIMD1TableNames, user: string): string[] {
  return [
    `CREATE TABLE ${q(t.projectionPending)} (provisioning_domain_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES ${user}, created_at TEXT NOT NULL, lease_id TEXT, lease_expires_at TEXT, PRIMARY KEY (provisioning_domain_id, user_id));`,
    idx(t.projectionPending, 'lease', 'lease_id'),
  ];
}

/** One migration file: its name, as the shipped file is named without `.sql`, and its statements. */
export interface SCIMD1MigrationFile {
  readonly name: string;
  readonly statements: readonly string[];
  readonly sql: string;
}

const PACKAGE = '-- SCIM 2.0 provisioning for Better Auth on Cloudflare D1 (@leed-ai/better-auth-scim-d1).';

const MIGRATIONS = [
  {
    name: '0001_scim_d1',
    header: [PACKAGE, '-- Apply after Better Auth has created its own tables.'],
    statements: initialStatements,
  },
  {
    name: '0002_scim_d1_projection_pending',
    header: [
      PACKAGE,
      '-- Pending projection work for requests that touch many users. Apply after 0001_scim_d1.',
    ],
    statements: pendingProjectionStatements,
  },
] as const;

const HEADER = MIGRATIONS[0].header;

const fileOf = (statements: readonly string[], header: readonly string[]) =>
  `${[...header, ...statements].join('\n')}\n`;

/**
 * The plugin's schema as the migration files the package ships in `migrations/`, in the order they
 * apply, one per schema change. Generate them when you rename tables or when Better Auth's user
 * table is not `user`, and apply the ones your database does not have yet.
 */
export function generateSCIMD1Migrations(options: SCIMD1MigrationOptions = {}): SCIMD1MigrationFile[] {
  const tables = resolveSCIMD1TableNames(options.tables);
  const user = `${q(options.betterAuthUser?.table ?? 'user')} (${q(options.betterAuthUser?.id ?? 'id')}) ON DELETE CASCADE`;
  return MIGRATIONS.map(({ name, header, statements }) => {
    const generated = statements(tables, user);
    return { name, statements: generated, sql: fileOf(generated, header) };
  });
}

/** Every statement of the current schema, one per array element, in the order they must run. */
export function generateSCIMD1MigrationStatements(options: SCIMD1MigrationOptions = {}): string[] {
  return generateSCIMD1Migrations(options).flatMap((file) => file.statements);
}

/**
 * The complete current schema as one SQL file, for a database that has none of the plugin's tables
 * yet. A database created from an earlier schema applies the later files of
 * {@link generateSCIMD1Migrations} instead.
 */
export function generateSCIMD1Migration(options: SCIMD1MigrationOptions = {}): string {
  return fileOf(generateSCIMD1MigrationStatements(options), HEADER);
}
