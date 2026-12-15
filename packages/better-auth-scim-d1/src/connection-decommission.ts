// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/connection-decommission.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { BetterAuthError } from '@better-auth/core/error';
import { generateId } from '@better-auth/core/utils/id';
import type { AuthContext } from 'better-auth';

import { findSCIMConnectionBinding, type SCIMConnectionBinding } from './connection-binding.ts';
import { findSCIMDomainPage, planDomainPageReconciliation } from './domain-reconciliation.ts';
import { RequestPlan } from './request-plan.ts';
import type { SCIMRuntime } from './scim-runtime.ts';
import { quoteIdentifier as q } from './tables.ts';
import { runSCIMWrite } from './write-attempts.ts';

const SCIM_DECOMMISSION_LEASE_DURATION_MS = 5 * 60 * 1000;

const conflict = (connectionId: string) => () =>
  new BetterAuthError(
    `SCIM connection "${connectionId}" changed repeatedly while decommissioning; retry the operation.`,
  );

const date = (value: string | null) => (value === null ? null : new Date(value));

/** The outcome of one decommission call. */
export function createDecommissionResult(binding: SCIMConnectionBinding) {
  if (binding.status === 'active') {
    throw new BetterAuthError(`SCIM connection "${binding.id}" has not started decommissioning.`);
  }
  return {
    connectionId: binding.id,
    provisioningDomainId: binding.provisioningDomainId,
    status: binding.status,
    decommissionedAt: date(binding.decommissionedAt),
    completedAt: date(binding.decommissionCompletedAt),
    retryAfter: binding.status === 'reconciling' ? date(binding.decommissionLeaseExpiresAt) : null,
    reconciledUsers: binding.decommissionReconciledUserCount,
    batches: binding.decommissionBatchCount,
  };
}

function assertDomain(binding: SCIMConnectionBinding, provisioningDomainId: string | undefined): void {
  if (provisioningDomainId === undefined || binding.provisioningDomainId === provisioningDomainId) return;
  throw new BetterAuthError(
    `SCIM connection "${binding.id}" is already bound to provisioning domain "${binding.provisioningDomainId}".`,
  );
}

/** Records the assertion that the binding is unchanged since it was read, and claims its next revision. */
function planBindingRevision(
  plan: RequestPlan,
  binding: SCIMConnectionBinding,
  set: Record<string, unknown>,
): void {
  const table = q(plan.store.tables.connection);
  plan.expect(`(SELECT revision FROM ${table} WHERE id = ?) = ?`, binding.id, binding.revision);
  const columns = Object.keys(set);
  plan.add(
    plan.prepare(
      `UPDATE ${table} SET revision = revision + 1${columns.map((column) => `, ${column} = ?`).join('')} WHERE id = ?`,
      ...Object.values(set),
      binding.id,
    ),
  );
}

async function acquireLease(
  runtime: SCIMRuntime,
  connectionId: string,
  provisioningDomainId: string | undefined,
): Promise<{ binding: SCIMConnectionBinding; leaseId?: string }> {
  const { store } = runtime;
  const leaseId = generateId(32);
  return await runSCIMWrite(
    async () => {
      let binding = await findSCIMConnectionBinding(store, connectionId);
      if (!binding) {
        if (!provisioningDomainId) {
          throw new BetterAuthError(`SCIM connection "${connectionId}" has no persisted binding.`);
        }
        const now = new Date().toISOString();
        await store.database
          .prepare(
            `INSERT INTO ${q(store.tables.connection)} (id, provisioning_domain_id, status, created_at, decommissioned_at, decommission_completed_at) VALUES (?, ?, 'complete', ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
          )
          .bind(connectionId, provisioningDomainId, now, now, now)
          .run();
        binding = await findSCIMConnectionBinding(store, connectionId);
        if (!binding)
          throw new BetterAuthError(`SCIM connection "${connectionId}" has no persisted binding.`);
      }
      assertDomain(binding, provisioningDomainId);
      if (binding.status === 'complete') return { binding };
      const now = new Date();
      const leaseHeld =
        binding.status === 'reconciling' &&
        binding.decommissionLeaseId !== null &&
        binding.decommissionLeaseExpiresAt !== null &&
        new Date(binding.decommissionLeaseExpiresAt).getTime() > now.getTime();
      if (leaseHeld) return { binding };
      const plan = new RequestPlan(store, now);
      planBindingRevision(plan, binding, {
        status: 'reconciling',
        decommissioned_at: binding.decommissionedAt ?? plan.timestamp,
        decommission_completed_at: null,
        decommission_lease_id: leaseId,
        decommission_lease_expires_at: new Date(
          now.getTime() + SCIM_DECOMMISSION_LEASE_DURATION_MS,
        ).toISOString(),
      });
      await plan.commit();
      const acquired = await findSCIMConnectionBinding(store, connectionId);
      if (!acquired) throw new BetterAuthError(`SCIM connection "${connectionId}" has no persisted binding.`);
      return { binding: acquired, leaseId };
    },
    { attempts: 10, conflictError: conflict(connectionId) },
  );
}

async function releaseLease(runtime: SCIMRuntime, connectionId: string, leaseId: string): Promise<void> {
  await runtime.store.database
    .prepare(
      `UPDATE ${q(runtime.store.tables.connection)} SET revision = revision + 1, decommission_lease_id = NULL, decommission_lease_expires_at = NULL WHERE id = ? AND decommission_lease_id = ? AND status = 'reconciling'`,
    )
    .bind(connectionId, leaseId)
    .run();
}

/** Reconciles one page under the lease and advances the checkpoint, in one batch. Returns the stored binding. */
async function reconcileNextPage(
  runtime: SCIMRuntime,
  auth: AuthContext,
  connectionId: string,
  leaseId: string,
): Promise<SCIMConnectionBinding> {
  const { store } = runtime;
  return await runSCIMWrite(
    async () => {
      const binding = await findSCIMConnectionBinding(store, connectionId);
      if (!binding)
        throw new BetterAuthError(
          `SCIM connection "${connectionId}" binding disappeared during decommissioning.`,
        );
      if (binding.status === 'complete') return binding;
      if (binding.decommissionLeaseId !== leaseId) {
        throw new BetterAuthError(
          `SCIM connection "${connectionId}" decommission lease was taken over by another worker.`,
        );
      }
      const page = await findSCIMDomainPage(
        store,
        binding.provisioningDomainId,
        binding.decommissionCursorUserId,
      );
      const plan = new RequestPlan(store);
      const renewal = new Date(plan.now.getTime() + SCIM_DECOMMISSION_LEASE_DURATION_MS).toISOString();
      const complete = {
        status: 'complete',
        decommission_completed_at: plan.timestamp,
        decommission_lease_id: null,
        decommission_lease_expires_at: null,
      };
      if (page) {
        await planDomainPageReconciliation(runtime, auth, plan, {
          provisioningDomainId: binding.provisioningDomainId,
          page,
          identity: true,
          retiringConnectionId: connectionId,
        });
      }
      planBindingRevision(plan, binding, {
        ...(page
          ? {
              decommission_cursor_user_id: page.cursorUserId,
              decommission_reconciled_user_count:
                binding.decommissionReconciledUserCount + page.userIds.length,
              decommission_batch_count: binding.decommissionBatchCount + 1,
            }
          : {}),
        ...(page?.hasMore ? { decommission_lease_expires_at: renewal } : complete),
      });
      await plan.commit();
      await plan.runAfterCommit(auth.logger);
      return (await findSCIMConnectionBinding(store, connectionId)) ?? binding;
    },
    { conflictError: conflict(connectionId) },
  );
}

/**
 * Permanently retires one connection: it stops authenticating at once, then every Better Auth user
 * of its provisioning domain is reconciled without it, one page per batch, under a renewable lease
 * so concurrent callers do not reconcile the same pages. A failure leaves the lease to expire and a
 * later call resumes from the last committed page.
 */
export async function decommissionSCIMConnection(
  runtime: SCIMRuntime,
  auth: AuthContext,
  input: { connectionId: string; provisioningDomainId?: string },
) {
  const acquired = await acquireLease(runtime, input.connectionId, input.provisioningDomainId);
  if (!acquired.leaseId) return createDecommissionResult(acquired.binding);
  const { leaseId } = acquired;
  try {
    for (;;) {
      const binding = await reconcileNextPage(runtime, auth, input.connectionId, leaseId);
      if (binding.status === 'complete') return createDecommissionResult(binding);
    }
  } catch (error) {
    try {
      await releaseLease(runtime, input.connectionId, leaseId);
    } catch {
      // An unreleased lease expires on its own; the operation's error is the one to report.
    }
    throw error;
  }
}
