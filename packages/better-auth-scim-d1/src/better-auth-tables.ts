// SPDX-License-Identifier: MIT
import { BetterAuthError } from '@better-auth/core/error';
import type { AuthContext } from 'better-auth';

import type { SCIMBetterAuthColumns } from './configuration.ts';
import type { RequestPlan, SCIMD1Store } from './request-plan.ts';
import { quoteIdentifier as q } from './tables.ts';

type TableSchema = AuthContext['tables'][string];
type FieldAttribute = TableSchema['fields'][string];
type FieldValue = Exclude<FieldAttribute['defaultValue'], (() => unknown) | undefined>;

/** A Better Auth table as configured: its SQL name and the column each field is stored in. */
export interface BetterAuthTable {
  readonly name: string;
  readonly fields: Readonly<Record<string, FieldAttribute>>;
  column(field: string): string;
}

/** The parts of Better Auth's context the plugin's SQL needs. */
export interface BetterAuthSQLContext {
  readonly tables: AuthContext['tables'];
  readonly adapter: {
    readonly options?: { readonly adapterConfig: { readonly usePlural?: boolean | undefined } } | undefined;
  };
  generateId(options: { model: 'user' }): string | false;
}

type BetterAuthModel = 'user' | 'session';

const isUpperCaseLetter = (char: string) => char === char.toUpperCase() && char !== char.toLowerCase();

/**
 * A camelCase name in snake_case, the way Kysely's `CamelCasePlugin` writes it with its default
 * options: an underscore before each upper-case letter that does not follow another one, no
 * underscore before digits (`emailVerified` -> `email_verified`, `userID` -> `user_id`).
 */
export function snakeCase(name: string): string {
  let out = name.slice(0, 1).toLowerCase();
  for (let index = 1; index < name.length; index += 1) {
    const char = name.charAt(index);
    const startsWord = isUpperCaseLetter(char) && !isUpperCaseLetter(name.charAt(index - 1));
    out += startsWord ? `_${char.toLowerCase()}` : char.toLowerCase();
  }
  return out;
}

/** The column a Better Auth field is stored in, after the plugin's `betterAuthColumns` option. */
function renameColumn(
  naming: SCIMBetterAuthColumns | undefined,
  input: { model: BetterAuthModel; field: string; column: string },
): string {
  if (naming === undefined || naming === 'as-configured') return input.column;
  if (naming === 'snake_case') return snakeCase(input.column);
  const column = naming(input);
  if (typeof column !== 'string' || column.length === 0) {
    throw new BetterAuthError(
      `SCIM betterAuthColumns returned no column name for ${input.model}.${input.field}.`,
    );
  }
  return column;
}

function resolveTable(
  context: BetterAuthSQLContext,
  model: BetterAuthModel,
  naming: SCIMBetterAuthColumns | undefined,
): BetterAuthTable | undefined {
  const schema = context.tables[model];
  if (!schema) return undefined;
  const usePlural = context.adapter.options?.adapterConfig.usePlural === true;
  const name = usePlural ? `${schema.modelName}s` : schema.modelName;
  return {
    name,
    fields: schema.fields,
    column: (field) =>
      renameColumn(naming, {
        model,
        field,
        column: field === 'id' ? 'id' : (schema.fields[field]?.fieldName ?? field),
      }),
  };
}

/**
 * Better Auth's user table under the host's configuration (model name, field names, plural names),
 * with its columns renamed by the plugin's `betterAuthColumns` option.
 */
export function betterAuthUserTable(
  context: BetterAuthSQLContext,
  naming?: SCIMBetterAuthColumns,
): BetterAuthTable {
  const table = resolveTable(context, 'user', naming);
  if (!table) throw new BetterAuthError('Better Auth has no user table.');
  return table;
}

/** Better Auth's session table, or undefined when sessions live only in secondary storage. */
export function betterAuthSessionTable(
  context: BetterAuthSQLContext,
  naming?: SCIMBetterAuthColumns,
): BetterAuthTable | undefined {
  return resolveTable(context, 'session', naming);
}

/** Encodes a value the way Better Auth's SQLite adapter stores it: ISO dates, 0/1 booleans, JSON objects. */
export function encodeBetterAuthValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return value;
}

/** A Better Auth user row as the plugin creates or reads it. */
export interface BetterAuthUserRecord {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

/** Reads the Better Auth user with this id or email, or null. */
export async function findBetterAuthUser(
  context: BetterAuthSQLContext,
  store: Pick<SCIMD1Store, 'database' | 'betterAuthColumns'>,
  where: { readonly id: string } | { readonly email: string },
): Promise<BetterAuthUserRecord | null> {
  const table = betterAuthUserTable(context, store.betterAuthColumns);
  const [field, value] = 'id' in where ? ['id', where.id] : ['email', where.email.toLowerCase()];
  const row = await store.database
    .prepare(
      `SELECT ${q(table.column('id'))} AS id, ${q(table.column('email'))} AS email, ${q(table.column('name'))} AS name FROM ${q(table.name)} WHERE ${q(table.column(field))} = ?`,
    )
    .bind(value)
    .first<{ id: unknown; email: unknown; name: unknown }>();
  if (!row) return null;
  return { id: String(row.id), email: String(row.email), name: String(row.name) };
}

/**
 * Records the insert of a new Better Auth user into the plan: the id comes from Better Auth's id
 * generator, the email is lowercased as Better Auth does, and every other field takes its configured
 * default. Better Auth's database hooks do not run for a user created this way.
 */
export async function planBetterAuthUserInsert(
  plan: RequestPlan,
  context: BetterAuthSQLContext,
  input: { readonly email: string; readonly name: string },
): Promise<BetterAuthUserRecord> {
  const id = context.generateId({ model: 'user' });
  if (typeof id !== 'string' || id.length === 0) {
    throw new BetterAuthError(
      'The SCIM D1 plugin creates users with string ids; set advanced.database.generateId to a string id strategy.',
    );
  }
  const table = betterAuthUserTable(context, plan.store.betterAuthColumns);
  const email = input.email.toLowerCase();
  const provided: Record<string, FieldValue> = {
    email,
    name: input.name,
    emailVerified: false,
    createdAt: plan.now,
    updatedAt: plan.now,
  };
  const columns: string[] = [q(table.column('id'))];
  const values: unknown[] = [id];
  for (const [field, attribute] of Object.entries(table.fields)) {
    if (field === 'id') continue;
    let value: FieldValue | undefined = provided[field];
    if (value === undefined && attribute.defaultValue !== undefined) {
      value =
        typeof attribute.defaultValue === 'function' ? attribute.defaultValue() : attribute.defaultValue;
    }
    if (value === undefined) continue;
    if (attribute.transform?.input) value = await attribute.transform.input(value);
    columns.push(q(table.column(field)));
    values.push(encodeBetterAuthValue(value));
  }
  plan.add(
    plan.prepare(
      `INSERT INTO ${q(table.name)} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ...values,
    ),
  );
  return { id, email, name: input.name };
}

/**
 * Records an update of a Better Auth user's email and name. Changing the email clears
 * `emailVerified`, as Better Auth's own profile update does.
 */
export function planBetterAuthUserProfileUpdate(
  plan: RequestPlan,
  context: BetterAuthSQLContext,
  current: BetterAuthUserRecord,
  input: { readonly email: string; readonly name: string },
): void {
  const table = betterAuthUserTable(context, plan.store.betterAuthColumns);
  const email = input.email.toLowerCase();
  if (email === current.email && input.name === current.name) return;
  const assignments = [`${q(table.column('email'))} = ?`, `${q(table.column('name'))} = ?`];
  const values: unknown[] = [email, input.name];
  if (email !== current.email) {
    assignments.push(`${q(table.column('emailVerified'))} = ?`);
    values.push(encodeBetterAuthValue(false));
  }
  assignments.push(`${q(table.column('updatedAt'))} = ?`);
  values.push(plan.timestamp);
  plan.add(
    plan.prepare(
      `UPDATE ${q(table.name)} SET ${assignments.join(', ')} WHERE ${q(table.column('id'))} = ?`,
      ...values,
      current.id,
    ),
  );
}

/** Records the deletion of every database session the user has. Returns false when sessions are not stored in the database. */
export function planBetterAuthSessionDeletion(
  plan: RequestPlan,
  context: BetterAuthSQLContext,
  userId: string,
): boolean {
  const table = betterAuthSessionTable(context, plan.store.betterAuthColumns);
  if (!table) return false;
  plan.add(plan.prepare(`DELETE FROM ${q(table.name)} WHERE ${q(table.column('userId'))} = ?`, userId));
  return true;
}
