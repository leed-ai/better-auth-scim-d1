// SPDX-License-Identifier: MIT
import { chunkJSONArray } from './d1-limits.ts';
import type { IdentityGraph, SCIMSubject } from './identity-graph.ts';
import type { RequestPlan } from './request-plan.ts';
import { createSCIMError } from './scim-error.ts';
import { quoteIdentifier as q } from './tables.ts';

const locked = new WeakMap<RequestPlan, Set<string>>();

/**
 * Records, once per Better Auth user per request, the assertion that the user's subject is still at
 * the revision the request read (or still absent), and the write that claims the next revision. Every
 * change to a user's SCIM state goes through this, so two requests that decided from the same state
 * cannot both commit: the second one's batch rolls back and is decided again.
 */
export function planSubjectLock(plan: RequestPlan, graph: IdentityGraph, userId: string): SCIMSubject {
  const seen = locked.get(plan) ?? new Set<string>();
  locked.set(plan, seen);
  const table = q(plan.store.tables.subject);
  const existing = graph.subjects.get(userId);
  if (seen.has(userId) && existing) return existing;
  seen.add(userId);
  plan.expect(`(SELECT revision FROM ${table} WHERE user_id = ?) IS ?`, userId, existing?.revision ?? null);
  if (existing) {
    plan.add(
      plan.prepare(
        `UPDATE ${table} SET revision = revision + 1, updated_at = ? WHERE user_id = ?`,
        plan.timestamp,
        userId,
      ),
    );
    return existing;
  }
  plan.add(
    plan.prepare(
      `INSERT INTO ${table} (user_id, profile_source_id, revision, created_at, updated_at) VALUES (?, NULL, 1, ?, ?)`,
      userId,
      plan.timestamp,
      plan.timestamp,
    ),
  );
  const subject: SCIMSubject = { userId, profileSourceId: null, revision: 0 };
  graph.subjects.set(userId, subject);
  return subject;
}

/** Records that a SCIM User now manages the Better Auth user's profile; another manager is a `uniqueness` conflict. */
export function planClaimProfileSource(plan: RequestPlan, subject: SCIMSubject, scimUserId: string): void {
  if (subject.profileSourceId === scimUserId) return;
  if (subject.profileSourceId) {
    throw createSCIMError('CONFLICT', {
      detail: 'Another SCIM source already manages this User profile',
      scimType: 'uniqueness',
    });
  }
  planProfileSource(plan, subject, scimUserId);
}

/** Records a change of the SCIM User that manages the Better Auth user's profile. */
export function planProfileSource(plan: RequestPlan, subject: SCIMSubject, scimUserId: string | null): void {
  if (subject.profileSourceId === scimUserId) return;
  subject.profileSourceId = scimUserId;
  plan.add(
    plan.prepare(
      `UPDATE ${q(plan.store.tables.subject)} SET profile_source_id = ? WHERE user_id = ?`,
      scimUserId,
      subject.userId,
    ),
  );
}

/**
 * Records {@link planSubjectLock} for many Better Auth users that all have subjects, as set-based
 * statements: per chunk of users, one assertion that every subject is at the revision read and one
 * increment.
 */
export function planSubjectLocks(plan: RequestPlan, graph: IdentityGraph, userIds: readonly string[]): void {
  const seen = locked.get(plan) ?? new Set<string>();
  locked.set(plan, seen);
  const pending = [...new Set(userIds)].filter((userId) => !seen.has(userId));
  const existing = pending.flatMap((userId) => {
    const subject = graph.subjects.get(userId);
    return subject ? [subject] : [];
  });
  for (const userId of pending) {
    if (!graph.subjects.has(userId)) planSubjectLock(plan, graph, userId);
  }
  if (existing.length === 0) return;
  for (const subject of existing) seen.add(subject.userId);
  const table = q(plan.store.tables.subject);
  for (const expected of chunkJSONArray(existing.map((subject) => [subject.userId, subject.revision]))) {
    plan.expect(
      `NOT EXISTS (SELECT 1 FROM json_each(?) AS e LEFT JOIN ${table} AS s ON s.user_id = json_extract(e.value, '$[0]') WHERE s.revision IS NOT json_extract(e.value, '$[1]'))`,
      expected,
    );
    plan.add(
      plan.prepare(
        `UPDATE ${table} SET revision = revision + 1, updated_at = ? WHERE user_id IN (SELECT json_extract(value, '$[0]') FROM json_each(?))`,
        plan.timestamp,
        expected,
      ),
    );
  }
}
