// SPDX-License-Identifier: MIT
import { D1_MAX_BOUND_PARAMETERS, D1_MAX_STATEMENT_BYTES, utf8Length } from '../../src/d1-limits.ts';
import { testDatabase } from './database.ts';

/** Thrown when a test prepares a statement Cloudflare D1 would refuse, or that breaks the plugin's own size rule. */
export class D1LimitError extends Error {
  constructor(message: string, sql: string) {
    super(`${message}: ${sql.slice(0, 200)}`);
    this.name = 'D1LimitError';
  }
}

function valueBytes(value: unknown): number {
  if (typeof value === 'string') return utf8Length(value);
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  return 8;
}

/**
 * Fails a statement as it is prepared or bound when it has more than {@link D1_MAX_BOUND_PARAMETERS}
 * bound parameters, or when its SQL, and its SQL together with its bound values, exceed
 * {@link D1_MAX_STATEMENT_BYTES}. workerd's SQLite enforces neither, so without this a test pass
 * says nothing about either limit.
 */
export function checkD1Statement(sql: string, values: readonly unknown[]): void {
  const sqlBytes = utf8Length(sql);
  if (sqlBytes > D1_MAX_STATEMENT_BYTES) {
    throw new D1LimitError(`SQL of ${sqlBytes} bytes exceeds ${D1_MAX_STATEMENT_BYTES}`, sql);
  }
  if (values.length > D1_MAX_BOUND_PARAMETERS) {
    throw new D1LimitError(`${values.length} bound parameters exceed ${D1_MAX_BOUND_PARAMETERS}`, sql);
  }
  const total = values.reduce<number>((sum, value) => sum + valueBytes(value), sqlBytes);
  if (total > D1_MAX_STATEMENT_BYTES) {
    throw new D1LimitError(
      `A statement of ${total} bytes with its values exceeds ${D1_MAX_STATEMENT_BYTES}`,
      sql,
    );
  }
}

const INSTALLED = Symbol.for('better-auth-scim-d1.d1-limits');

/** The D1 binding's prototype, as the harness rewrites it. */
interface DatabasePrototype {
  prepare: (this: D1Database, sql: string) => D1PreparedStatement;
  [INSTALLED]?: true;
}

/** A prepared statement's prototype, as the harness rewrites it. */
interface StatementPrototype {
  bind: (this: D1PreparedStatement, ...values: unknown[]) => D1PreparedStatement;
}

/**
 * Wraps the test database's `prepare` and its statements' `bind` in {@link checkD1Statement}. The
 * wrappers sit on the classes' prototypes, so every statement on the binding is checked: the
 * plugin's, Better Auth's, the hooks' and the tests' own.
 */
export function installD1LimitHarness(database: D1Database = testDatabase()): void {
  // The binding's and a statement's prototypes carry `prepare` and `bind`; rewriting them reaches every caller.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const databasePrototype = Object.getPrototypeOf(database) as DatabasePrototype;
  if (databasePrototype[INSTALLED]) return;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const statementPrototype = Object.getPrototypeOf(database.prepare('SELECT 1')) as StatementPrototype;
  const { prepare } = databasePrototype;
  const { bind } = statementPrototype;
  const sqlOf = new WeakMap<object, string>();
  databasePrototype.prepare = function prepareWithinLimits(sql) {
    checkD1Statement(sql, []);
    const statement = prepare.call(this, sql);
    sqlOf.set(statement, sql);
    return statement;
  };
  statementPrototype.bind = function bindWithinLimits(...values) {
    const sql = sqlOf.get(this) ?? '';
    checkD1Statement(sql, values);
    const statement = bind.apply(this, values);
    sqlOf.set(statement, sql);
    return statement;
  };
  databasePrototype[INSTALLED] = true;
}
