// SPDX-License-Identifier: MIT
import type { SCIMHookStatements, SCIMReadContext, SCIMReconcileContext } from './hook-types.ts';
import type { RequestPlan, SCIMD1Store } from './request-plan.ts';
import { createSCIMError, runSCIMApplicationCallback } from './scim-error.ts';

/** The read-only context hooks receive: statements can be prepared and read, never batched or executed here. */
export function createSCIMReadContext(store: SCIMD1Store): SCIMReadContext {
  const { database } = store;
  return { database: { prepare: (query: string) => database.prepare(query) } };
}

/** The context reconcile hooks receive. */
export function createSCIMReconcileContext(plan: RequestPlan): SCIMReconcileContext {
  return { ...createSCIMReadContext(plan.store), now: plan.now };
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
