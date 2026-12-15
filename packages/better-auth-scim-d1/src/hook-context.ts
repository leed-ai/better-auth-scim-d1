// SPDX-License-Identifier: MIT
import type {
  SCIMHookRejection,
  SCIMHookStatements,
  SCIMIdentityResolutionContext,
  SCIMReadContext,
  SCIMReconcileContext,
} from './hook-types.ts';
import type { RequestPlan, SCIMD1Store } from './request-plan.ts';
import { createSCIMError, runSCIMApplicationCallback, SCIM_ERROR_TYPES } from './scim-error.ts';
import { keepSCIMSessions } from './session-revocation.ts';

/** The read-only context hooks receive: statements can be prepared and read, never batched or executed here. */
export function createSCIMReadContext(store: SCIMD1Store): SCIMReadContext {
  const { database } = store;
  return { database: { prepare: (query: string) => database.prepare(query) } };
}

/** The context reconcile hooks receive for one Better Auth user. */
export function createSCIMReconcileContext(plan: RequestPlan, userId: string): SCIMReconcileContext {
  return {
    ...createSCIMReadContext(plan.store),
    now: plan.now,
    afterCommit: (callback) => {
      plan.afterCommit(callback);
    },
    keepSessions: () => {
      keepSCIMSessions(plan, userId);
    },
  };
}

/**
 * The context `identity.resolveUser` receives. It runs before the request's plan exists, so its
 * after-commit callbacks are collected and handed to the plan with {@link RequestPlan.afterCommit}
 * once the request decides to write.
 */
export function createSCIMIdentityResolutionContext(
  store: SCIMD1Store,
  afterCommit: (() => Promise<void> | void)[],
): SCIMIdentityResolutionContext {
  return {
    ...createSCIMReadContext(store),
    afterCommit: (callback) => {
      afterCommit.push(callback);
    },
  };
}

/** Whether a value is a prepared D1 statement. */
export function isStatement(value: unknown): value is D1PreparedStatement {
  return typeof value === 'object' && value !== null && 'bind' in value && 'run' in value;
}

/**
 * Runs a reconcile hook and adds the statements it returns to the request's batch. A hook that
 * throws, or returns anything but prepared statements, fails the request with a SCIM error and
 * nothing is written.
 */
export async function planHookStatements(
  plan: RequestPlan,
  hook: () => SCIMHookStatements | Promise<SCIMHookStatements>,
  detail: string,
): Promise<void> {
  const statements = await runSCIMApplicationCallback(hook, detail);
  if (statements === undefined || statements === null) return;
  if (!Array.isArray(statements) || !statements.every(isStatement)) {
    throw createSCIMError('INTERNAL_SERVER_ERROR', { detail });
  }
  plan.add(...statements);
}

/** The statuses a hook rejection may answer with. */
const SCIM_HOOK_REJECTION_STATUSES: ReadonlySet<unknown> = new Set([400, 403, 409]);

/** A well-formed rejection: a string `detail`, an allowed `status` and a known `scimType`, when given. */
export function isSCIMHookRejection(value: unknown): value is SCIMHookRejection {
  if (typeof value !== 'object' || value === null) return false;
  const { action, detail, status, scimType } = value as Partial<Record<keyof SCIMHookRejection, unknown>>;
  return (
    action === 'reject' &&
    typeof detail === 'string' &&
    (status === undefined || SCIM_HOOK_REJECTION_STATUSES.has(status)) &&
    (scimType === undefined || SCIM_ERROR_TYPES.some((type) => type === scimType))
  );
}

/** Throws the SCIM error a hook's rejection answers, `defaultStatus` unless it gives one. */
export function throwSCIMHookRejection(rejection: SCIMHookRejection, defaultStatus: 400 | 403): never {
  throw createSCIMError(rejection.status ?? defaultStatus, {
    detail: rejection.detail,
    ...(rejection.scimType ? { scimType: rejection.scimType } : {}),
  });
}

/**
 * Answers a gate hook's decision. Nothing (`undefined` or `null`, and `{ action: 'allow' }` when `allowAction` is set) lets
 * the request proceed; a well-formed rejection answers its SCIM error. Anything else, a malformed
 * rejection included, is a programming error in the host: it answers a SCIM 500 with `detail` and
 * never lets the request through.
 */
export function answerSCIMHookDecision(
  result: unknown,
  options: { readonly defaultStatus: 400 | 403; readonly allowAction?: boolean; readonly detail: string },
): void {
  if (result === undefined || result === null) return;
  if (options.allowAction && typeof result === 'object' && result !== null && 'action' in result) {
    if (result.action === 'allow' && Object.keys(result).length === 1) return;
  }
  if (isSCIMHookRejection(result)) throwSCIMHookRejection(result, options.defaultStatus);
  throw createSCIMError('INTERNAL_SERVER_ERROR', { detail: options.detail });
}
