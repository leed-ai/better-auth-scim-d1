// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/identity.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import {
  createSCIMIdentityResolutionContext,
  isSCIMHookRejection,
  throwSCIMHookRejection,
} from './hook-context.ts';
import type { SCIMIdentityResolution, SCIMIdentityResolutionInput } from './hook-types.ts';
import type { RequestPlan } from './request-plan.ts';
import { createSCIMError, runSCIMApplicationCallback } from './scim-error.ts';
import type { SCIMRequestContext } from './scim-runtime.ts';
import type { SCIMUser } from './scim-user-record.ts';
import { quoteIdentifier as q } from './tables.ts';

/** A create-or-link decision; a rejection has already been answered as a SCIM error. */
export type SCIMAcceptedResolution = Exclude<SCIMIdentityResolution, { action: 'reject' }>;

interface TombstoneRow {
  provisioning_domain_id: string;
  user_id: string;
  profile: 'manage' | 'preserve';
}

/** Asks `identity.resolveUser`, answering its `reject` as a SCIM error; `create` when there is no hook. */
async function askResolveUser(
  context: SCIMRequestContext,
  input: SCIMIdentityResolutionInput,
  afterCommit: (() => Promise<void> | void)[],
): Promise<SCIMAcceptedResolution> {
  const identity = context.options.identity;
  const resolution: unknown = identity?.resolveUser
    ? await runSCIMApplicationCallback(
        () => identity.resolveUser?.(input, createSCIMIdentityResolutionContext(context.store, afterCommit)),
        'SCIM identity resolution failed',
      )
    : undefined;
  if (resolution === undefined || resolution === null) return { action: 'create' };
  if (isSCIMHookRejection(resolution)) throwSCIMHookRejection(resolution, 403);
  if (isAcceptedResolution(resolution)) return resolution;
  // An answer the contract does not define is a host programming error, never an admission.
  throw createSCIMError('INTERNAL_SERVER_ERROR', { detail: 'SCIM identity resolution failed' });
}

function isAcceptedResolution(value: unknown): value is SCIMAcceptedResolution {
  if (typeof value !== 'object' || value === null || !('action' in value)) return false;
  if (value.action === 'create') return true;
  return (
    value.action === 'link' &&
    'userId' in value &&
    typeof value.userId === 'string' &&
    value.userId.length > 0 &&
    'profile' in value &&
    (value.profile === 'manage' || value.profile === 'preserve')
  );
}

/**
 * Decides whether an incoming SCIM User creates a Better Auth user or links an existing one, asking
 * `identity.resolveUser`, whose `reject` is answered as a SCIM error before anything is written. A
 * connection-scoped externalId that a deleted SCIM User left behind relinks the same user: the hook
 * is asked with `relink` set and can only refuse it; any other answer relinks the tombstone's user.
 */
export async function resolveSCIMIdentity(
  context: SCIMRequestContext,
  input: SCIMIdentityResolutionInput,
): Promise<{
  resolution: SCIMAcceptedResolution;
  tombstone: boolean;
  /** Callbacks `resolveUser` registered, for the plan to run after it commits. */
  afterCommit: readonly (() => Promise<void> | void)[];
}> {
  const afterCommit: (() => Promise<void> | void)[] = [];
  const externalId = input.resource.externalId;
  if (externalId) {
    const tombstone = await context.store.database
      .prepare(
        `SELECT provisioning_domain_id, user_id, profile FROM ${q(context.store.tables.identityTombstone)} WHERE connection_id = ? AND external_id = ?`,
      )
      .bind(input.connectionId, externalId)
      .first<TombstoneRow>();
    if (tombstone) {
      if (tombstone.provisioning_domain_id !== input.provisioningDomainId) {
        throw createSCIMError('CONFLICT', {
          detail: 'The connection provisioningDomainId changed after this User was deleted',
        });
      }
      const relink = { userId: tombstone.user_id, profile: tombstone.profile };
      await askResolveUser(context, { ...input, relink }, afterCommit);
      return { resolution: { action: 'link', ...relink }, tombstone: true, afterCommit };
    }
  }
  const resolution = await askResolveUser(context, input, afterCommit);
  return { resolution, tombstone: false, afterCommit };
}

/** Records the removal of the tombstone a relinked externalId consumed. */
export function planTombstoneConsumption(plan: RequestPlan, connectionId: string, externalId: string): void {
  plan.add(
    plan.prepare(
      `DELETE FROM ${q(plan.store.tables.identityTombstone)} WHERE connection_id = ? AND external_id = ?`,
      connectionId,
      externalId,
    ),
  );
}

/**
 * Records the externalId link a deleted SCIM User leaves behind, so the identity provider can
 * re-create it later and reach the same Better Auth user, managing its profile as before.
 */
export function planTombstonePreservation(
  plan: RequestPlan,
  source: SCIMUser,
  managesProfile: boolean,
): void {
  if (!source.externalId) return;
  plan.add(
    plan.prepare(
      `INSERT INTO ${q(plan.store.tables.identityTombstone)} (connection_id, external_id, provisioning_domain_id, user_id, profile, deleted_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (connection_id, external_id) DO UPDATE SET user_id = excluded.user_id, profile = excluded.profile, deleted_at = excluded.deleted_at`,
      source.connectionId,
      source.externalId,
      source.provisioningDomainId,
      source.userId,
      managesProfile ? 'manage' : 'preserve',
      plan.timestamp,
    ),
  );
}

/** Applies Better Auth's `user.validateUserInfo` gate to a user SCIM is about to create. */
export async function assertSCIMUserInfoValid(
  context: SCIMRequestContext,
  user: { email: string; name: string },
): Promise<void> {
  const validate = context.auth.options.user?.validateUserInfo;
  if (!validate) return;
  let result: Awaited<ReturnType<typeof validate>>;
  try {
    result = await validate({ user, source: { method: 'scim', action: 'create-user' } }, context.endpoint);
  } catch {
    throw createSCIMError('FORBIDDEN', { detail: 'User validation failed' });
  }
  if (result?.error) throw createSCIMError('FORBIDDEN', { detail: result.errorDescription || result.error });
}
