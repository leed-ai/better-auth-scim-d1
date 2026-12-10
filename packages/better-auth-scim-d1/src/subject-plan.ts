// SPDX-License-Identifier: MIT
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
