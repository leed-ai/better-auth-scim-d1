// SPDX-License-Identifier: MIT
import type { SCIMBetterAuthColumns } from './configuration.ts';
import { REQUEST_GUARD_CONSTRAINT_SUFFIX } from './migration.ts';
import { quoteIdentifier, type SCIMD1TableNames } from './tables.ts';

/** Where the plugin reports failures that cannot change a response, such as Better Auth's `logger`. */
export interface SCIMLogger {
  error(message: string, ...args: unknown[]): void;
}

/** The D1 database and the table names one plugin instance uses. */
export interface SCIMD1Store {
  readonly database: D1Database;
  readonly tables: SCIMD1TableNames;
  /** How Better Auth's columns are named in D1 (the `betterAuthColumns` option). */
  readonly betterAuthColumns?: SCIMBetterAuthColumns;
}

/**
 * Thrown by {@link RequestPlan.commit} when an assertion the request made about the state it read no
 * longer holds: another request changed that state between this request's reads and its batch.
 * Nothing was written; the request can be decided again from fresh reads.
 */
export class SCIMStaleReadError extends Error {
  constructor() {
    super('The state this request read changed before its batch committed.');
    this.name = 'SCIMStaleReadError';
  }
}

/** The kind of SQLite constraint a batch broke. */
export type SCIMConstraintKind = 'unique' | 'foreign-key';

/** Thrown by {@link RequestPlan.commit} when the batch broke a unique or foreign key constraint. Nothing was written. */
export class SCIMConstraintError extends Error {
  readonly kind: SCIMConstraintKind;
  constructor(kind: SCIMConstraintKind, message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'SCIMConstraintError';
    this.kind = kind;
  }
}

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` ${error.cause.message}` : '';
  return `${error.message}${cause}`;
}

/** Maps a failed batch's error to a stale read, a constraint failure, or the original error. */
export function classifyBatchError(error: unknown, tables: SCIMD1TableNames): unknown {
  const message = errorMessage(error);
  if (message.includes(`CHECK constraint failed: ${tables.requestGuard}${REQUEST_GUARD_CONSTRAINT_SUFFIX}`)) {
    return new SCIMStaleReadError();
  }
  if (
    /UNIQUE constraint failed|PRIMARY KEY constraint failed|SQLITE_CONSTRAINT_(UNIQUE|PRIMARYKEY)/.test(
      message,
    )
  ) {
    return new SCIMConstraintError('unique', message, error);
  }
  if (/FOREIGN KEY constraint failed|SQLITE_CONSTRAINT_FOREIGNKEY/.test(message)) {
    return new SCIMConstraintError('foreign-key', message, error);
  }
  return error;
}

/**
 * The writes of one SCIM request, committed together in a single `D1Database.batch()`.
 *
 * A request reads what it needs, decides, and records here every statement it will write together
 * with assertions ({@link expect}) that the rows it decided from are unchanged. `commit` sends the
 * assertions and the writes as one batch: D1 runs a batch as one transaction, so either every
 * assertion holds and every write lands, or nothing does.
 */
export class RequestPlan {
  readonly store: SCIMD1Store;
  /** The instant the request decided at; every timestamp it writes uses it. */
  readonly now: Date;
  readonly #requestId = crypto.randomUUID();
  readonly #statements: D1PreparedStatement[] = [];
  readonly #afterCommit: (() => Promise<void> | void)[] = [];
  #guards = 0;
  #committed = false;

  constructor(store: SCIMD1Store, now: Date = new Date()) {
    this.store = store;
    this.now = now;
  }

  /** The request's timestamp as stored: an ISO 8601 string. */
  get timestamp(): string {
    return this.now.toISOString();
  }

  /** The number of statements recorded so far, assertions included. */
  get size(): number {
    return this.#statements.length;
  }

  /** Prepares a statement against the plan's database. */
  prepare(sql: string, ...params: readonly unknown[]): D1PreparedStatement {
    return this.store.database.prepare(sql).bind(...params);
  }

  /** Records statements that commit with the request, in order. */
  add(...statements: readonly D1PreparedStatement[]): void {
    this.#statements.push(...statements);
  }

  /**
   * Records an assertion that `condition`, an SQL boolean expression over `params`, is true when the
   * batch reaches it. Statements recorded later only run if it holds; if it does not, the whole batch
   * rolls back and `commit` throws {@link SCIMStaleReadError}.
   */
  expect(condition: string, ...params: readonly unknown[]): void {
    const table = quoteIdentifier(this.store.tables.requestGuard);
    this.#statements.push(
      this.prepare(
        `INSERT INTO ${table} (request_id, sequence, ok) VALUES (?, ?, CASE WHEN (${condition}) THEN 1 ELSE 0 END)`,
        this.#requestId,
        this.#guards,
        ...params,
      ),
    );
    this.#guards += 1;
  }

  /**
   * Registers work that runs only once the batch has committed, such as clearing a cache that mirrors
   * rows the batch changed. Callbacks run in order after the batch; one that fails is logged and the
   * rest still run, and the batch stays committed.
   */
  afterCommit(callback: () => Promise<void> | void): void {
    this.#afterCommit.push(callback);
  }

  /** Runs the callbacks registered with {@link afterCommit}, logging each failure to `logger`. */
  async runAfterCommit(logger: SCIMLogger): Promise<void> {
    if (!this.#committed) throw new Error('A request plan runs its after-commit work only once committed.');
    for (const callback of this.#afterCommit) {
      try {
        await callback();
      } catch (error) {
        logger.error('SCIM after-commit callback failed', error);
      }
    }
  }

  /** Sends every recorded statement as one batch. Throws {@link SCIMStaleReadError} or {@link SCIMConstraintError} when it rolls back. */
  async commit(): Promise<D1Result[]> {
    if (this.#committed) throw new Error('A request plan commits once.');
    this.#committed = true;
    if (this.#statements.length === 0) return [];
    const statements = [...this.#statements];
    if (this.#guards > 0) {
      const table = quoteIdentifier(this.store.tables.requestGuard);
      statements.push(this.prepare(`DELETE FROM ${table} WHERE request_id = ?`, this.#requestId));
    }
    try {
      return await this.store.database.batch(statements);
    } catch (error) {
      throw classifyBatchError(error, this.store.tables);
    }
  }
}
