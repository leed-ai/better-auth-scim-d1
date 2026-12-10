// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import { SCIMConstraintError, SCIMStaleReadError } from '../src/request-plan.ts';
import { runSCIMWrite, SCIM_WRITE_ATTEMPTS } from '../src/write-attempts.ts';

const unique = () => new SCIMConstraintError('unique', 'UNIQUE constraint failed', undefined);
const foreignKey = () => new SCIMConstraintError('foreign-key', 'FOREIGN KEY constraint failed', undefined);

/** Fails with each error in turn, then returns the attempt number. */
function failing(errors: readonly unknown[]): { calls: () => number; attempt: () => Promise<number> } {
  let calls = 0;
  return {
    calls: () => calls,
    attempt: async () => {
      calls += 1;
      const error: unknown = errors[calls - 1];
      if (error !== undefined) throw error;
      return calls;
    },
  };
}

async function scimBody(promise: Promise<unknown>): Promise<unknown> {
  const error: unknown = await promise.catch((caught: unknown) => caught);
  return typeof error === 'object' && error !== null && 'body' in error ? error.body : error;
}

describe('runSCIMWrite', () => {
  it('returns the first committed attempt', async () => {
    const run = failing([]);
    expect(await runSCIMWrite(run.attempt)).toBe(1);
  });

  it('decides again from fresh reads after a stale read', async () => {
    const run = failing([new SCIMStaleReadError(), new SCIMStaleReadError()]);
    expect(await runSCIMWrite(run.attempt)).toBe(3);
  });

  it('answers a conflict when every attempt read stale state', async () => {
    const run = failing(Array.from({ length: SCIM_WRITE_ATTEMPTS }, () => new SCIMStaleReadError()));
    expect(await scimBody(runSCIMWrite(run.attempt, { conflictDetail: 'busy' }))).toEqual({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
      status: '409',
      detail: 'busy',
    });
    expect(run.calls()).toBe(SCIM_WRITE_ATTEMPTS);
  });

  it('re-reads once after a constraint failure', async () => {
    const run = failing([unique()]);
    expect(await runSCIMWrite(run.attempt)).toBe(2);
  });

  it('answers uniqueness when a unique constraint fails again', async () => {
    const run = failing([unique(), unique()]);
    expect(await scimBody(runSCIMWrite(run.attempt))).toMatchObject({
      status: '409',
      scimType: 'uniqueness',
    });
    expect(run.calls()).toBe(2);
  });

  it('answers a plain conflict when a reference keeps disappearing', async () => {
    const run = failing([foreignKey(), foreignKey()]);
    const body = await scimBody(runSCIMWrite(run.attempt));
    expect(body).toMatchObject({ status: '409' });
    expect(body).not.toHaveProperty('scimType');
  });

  it('passes every other error straight through', async () => {
    const failure = new Error('boom');
    const run = failing([failure]);
    await expect(runSCIMWrite(run.attempt)).rejects.toBe(failure);
    expect(run.calls()).toBe(1);
  });
});
