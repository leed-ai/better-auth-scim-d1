// SPDX-License-Identifier: MIT
import { BetterAuthError } from '@better-auth/core/error';
import * as z from 'zod';

import { isStatement } from './hook-context.ts';
import {
  actorIdSchema,
  credentialPolicySchema,
  managedConnectionIdSchema,
  provisioningDomainIdSchema,
} from './managed-connection-endpoints.ts';
import { SCIM_MANAGED_CREDENTIAL_ID_PREFIX } from './managed-credentials.ts';
import type { RequestPlan } from './request-plan.ts';

/** A managed connection change, as `additionalStatements` sees it. */
export interface SCIMManagedChange {
  readonly operation: 'create' | 'rotate' | 'revoke';
  readonly connectionId: string;
  /** The credential issued (create, rotate) or revoked (revoke). */
  readonly credentialId: string;
  readonly provisioningDomainId: string;
  readonly actorId: string;
  /** The change's timestamp, as the plugin stores it. */
  readonly now: Date;
}

/**
 * Statements a caller commits in the same batch as a managed connection change, after the plugin's own
 * writes: prepared statements, or a function returning them that gets the ids the plugin generates. A
 * function is called again when the change is decided again after a concurrent one.
 */
export type SCIMManagedAdditionalStatements =
  | readonly D1PreparedStatement[]
  | ((
      change: SCIMManagedChange,
      context: { readonly database: D1Database },
    ) => readonly D1PreparedStatement[] | Promise<readonly D1PreparedStatement[]>);

const additionalStatementsSchema = z
  .custom<SCIMManagedAdditionalStatements>(
    (value) => typeof value === 'function' || (Array.isArray(value) && value.every(isStatement)),
    { message: 'additionalStatements must be prepared D1 statements or a function returning them' },
  )
  .optional();

export const createManagedConnectionBodySchema = z.object({
  creationRequestId: z.string().trim().min(16).max(255),
  provisioningDomainId: provisioningDomainIdSchema,
  actorId: actorIdSchema,
  ...credentialPolicySchema,
  additionalStatements: additionalStatementsSchema,
});
export const rotateManagedCredentialBodySchema = z.object({
  connectionId: managedConnectionIdSchema,
  provisioningDomainId: provisioningDomainIdSchema,
  actorId: actorIdSchema,
  ...credentialPolicySchema,
  additionalStatements: additionalStatementsSchema,
});
export const revokeManagedCredentialBodySchema = z.object({
  connectionId: managedConnectionIdSchema,
  provisioningDomainId: provisioningDomainIdSchema,
  credentialId: z.string().startsWith(SCIM_MANAGED_CREDENTIAL_ID_PREFIX).max(255),
  actorId: actorIdSchema,
  additionalStatements: additionalStatementsSchema,
});

/** Adds the caller's `additionalStatements` to the change's batch, after the plugin's own writes. */
export async function planManagedAdditionalStatements(
  plan: RequestPlan,
  additional: SCIMManagedAdditionalStatements | undefined,
  change: Omit<SCIMManagedChange, 'now'>,
): Promise<void> {
  if (additional === undefined) return;
  const statements: unknown =
    typeof additional === 'function'
      ? await additional({ ...change, now: plan.now }, { database: plan.store.database })
      : additional;
  if (!Array.isArray(statements) || !statements.every(isStatement)) {
    throw new BetterAuthError('SCIM additionalStatements must return prepared D1 statements.');
  }
  plan.addCallerStatements(...statements);
}
