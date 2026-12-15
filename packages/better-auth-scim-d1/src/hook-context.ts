// SPDX-License-Identifier: MIT
import type {
  SCIMHookStatements,
  SCIMIdentityResolutionContext,
  SCIMReadContext,
  SCIMReconcileContext,
} from './hook-types.ts';
import type { RequestPlan, SCIMD1Store } from './request-plan.ts';
import { createSCIMError, runSCIMApplicationCallback } from './scim-error.ts';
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

function isStatement(value: unknown): value is D1PreparedStatement {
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
