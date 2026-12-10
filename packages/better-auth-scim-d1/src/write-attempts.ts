// SPDX-License-Identifier: MIT
import { SCIMConstraintError, SCIMStaleReadError } from './request-plan.ts';
import { createSCIMError } from './scim-error.ts';

/** How many times a request is decided from fresh reads before it answers a concurrency conflict. */
export const SCIM_WRITE_ATTEMPTS = 3;

/** Options for {@link runSCIMWrite}. */
export interface SCIMWriteOptions {
  /** The SCIM error detail when every attempt was overtaken by a concurrent change. */
  readonly conflictDetail?: string;
  /** How many attempts to make. Defaults to {@link SCIM_WRITE_ATTEMPTS}. */
  readonly attempts?: number;
  /** The error to throw instead of a SCIM error, for callers outside the SCIM protocol. */
  readonly conflictError?: (reason: 'stale' | 'unique' | 'reference') => Error;
}

/**
 * Runs one request's read, decide and commit cycle until it commits.
 *
 * `attempt` must read afresh, decide, and commit one {@link RequestPlan}. When its batch rolls back
 * because the state it read changed ({@link SCIMStaleReadError}), the request is decided again from
 * new reads. When the batch broke a constraint ({@link SCIMConstraintError}), a concurrent request
 * claimed the same unique key or removed a referenced row; the request is decided once more, and that
 * re-read either answers the conflict the way a sequential request would (`uniqueness`, not found) or
 * finds the conflict gone and commits. A second constraint failure answers RFC 7644 `uniqueness`.
 */
export async function runSCIMWrite<Result>(
  attempt: (attemptNumber: number) => Promise<Result>,
  options: SCIMWriteOptions = {},
): Promise<Result> {
  const attempts = options.attempts ?? SCIM_WRITE_ATTEMPTS;
  let constraintFailures = 0;
  for (let attemptNumber = 1; attemptNumber <= attempts; attemptNumber += 1) {
    try {
      return await attempt(attemptNumber);
    } catch (error) {
      if (error instanceof SCIMStaleReadError) continue;
      if (!(error instanceof SCIMConstraintError)) throw error;
      constraintFailures += 1;
      if (constraintFailures > 1 || attemptNumber === attempts) {
        const reason = error.kind === 'unique' ? 'unique' : 'reference';
        if (options.conflictError) throw options.conflictError(reason);
        if (reason === 'unique') {
          throw createSCIMError('CONFLICT', {
            detail: 'A concurrent request created a conflicting resource',
            scimType: 'uniqueness',
          });
        }
        throw createSCIMError('CONFLICT', {
          detail: 'A resource this request references changed concurrently',
        });
      }
    }
  }
  if (options.conflictError) throw options.conflictError('stale');
  throw createSCIMError('CONFLICT', {
    detail: options.conflictDetail ?? 'The SCIM resource changed concurrently; retry the request',
  });
}
