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

/**
 * Thrown by {@link RequestPlan.commit} when a statement the caller added (managed endpoints'
 * `additionalStatements`) failed while the plugin's own writes would have succeeded. Nothing was
 * written; the original database error is the `cause`. The request is not retried.
 *
 * The plugin decides this by replaying its own statements in a batch that always rolls back. If a
 * concurrent change makes those fail in the replay too, the original batch error is surfaced as it
 * would be without caller statements: a constraint error is retried and may end as a conflict (for a
 * create, `SCIM_MANAGED_CREATION_REQUEST_ID_CONFLICT`). Either way the batch was rolled back.
 */
export class SCIMAdditionalStatementsError extends Error {
  constructor(cause: unknown) {
    super(`A statement in additionalStatements failed, so nothing was written: ${errorMessage(cause)}`, {
      cause,
    });
    this.name = 'SCIMAdditionalStatementsError';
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
  /** Where the caller's statements start, when there are any; they always come last. */
  #callerFrom: number | undefined;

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
   * Records statements the caller of a server-only endpoint supplied, after every statement of the
   * plugin's own. A failure the plugin's own writes would not have had is reported as
   * {@link SCIMAdditionalStatementsError} rather than as a conflict.
   */
  addCallerStatements(...statements: readonly D1PreparedStatement[]): void {
    if (statements.length === 0) return;
    this.#callerFrom ??= this.#statements.length;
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
      const classified = classifyBatchError(error, this.store.tables);
      if (classified instanceof SCIMStaleReadError || this.#callerFrom === undefined) throw classified;
      if (await this.#ownWritesSucceed(this.#callerFrom)) throw new SCIMAdditionalStatementsError(error);
      throw classified;
    }
  }

  /**
   * Runs the plugin's own statements (those before `callerFrom`) as a batch that always rolls back,
   * ended by a guard row that breaks a NOT NULL constraint no other statement can: reaching it means
   * every statement before it succeeded. Writes nothing.
   */
  async #ownWritesSucceed(callerFrom: number): Promise<boolean> {
    const table = quoteIdentifier(this.store.tables.requestGuard);
    const marker = `${this.#requestId}:own-writes`;
    try {
      await this.store.database.batch([
        ...this.#statements.slice(0, callerFrom),
        this.prepare(`INSERT INTO ${table} (request_id, sequence, ok) VALUES (?, 0, NULL)`, marker),
      ]);
    } catch (error) {
      return errorMessage(error).includes(`NOT NULL constraint failed: ${this.store.tables.requestGuard}.ok`);
    }
    return false;
  }
}
