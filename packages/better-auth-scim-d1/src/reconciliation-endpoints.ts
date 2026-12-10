// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/connection-decommission.ts and projection.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { BetterAuthError } from '@better-auth/core/error';
import { createAuthEndpoint } from 'better-auth/api';
import * as z from 'zod';

import { decommissionSCIMConnection } from './connection-decommission.ts';
import { findSCIMDomainPage, planDomainPageReconciliation } from './domain-reconciliation.ts';
import { processPendingProjectionPage } from './pending-projection.ts';
import { RequestPlan } from './request-plan.ts';
import type { SCIMRuntime } from './scim-runtime.ts';
import { runSCIMWrite } from './write-attempts.ts';

const decommissionConnectionBodySchema = z.object({
  connectionId: z.string().trim().min(1).max(255),
  provisioningDomainId: z.string().trim().min(1).max(255).optional(),
});
const reconcileProjectionBodySchema = z.object({
  provisioningDomainId: z.string().trim().min(1).max(255),
});

const processPendingProjectionBodySchema = reconcileProjectionBodySchema;

/**
 * The trusted, server-only endpoints that retire a connection, replay a domain's projection, and
 * process a domain's pending projection work.
 */
export function createReconciliationEndpoints(runtime: SCIMRuntime) {
  return {
    decommissionSCIMConnection: createAuthEndpoint.serverOnly(
      { method: 'POST', body: decommissionConnectionBodySchema },
      async (ctx) =>
        ctx.json(
          await decommissionSCIMConnection(runtime, ctx.context, {
            connectionId: ctx.body.connectionId,
            ...(ctx.body.provisioningDomainId ? { provisioningDomainId: ctx.body.provisioningDomainId } : {}),
          }),
        ),
    ),
    reconcileSCIMProjection: createAuthEndpoint.serverOnly(
      { method: 'POST', body: reconcileProjectionBodySchema },
      async (ctx) => {
        if (!runtime.options.projection) {
          throw new BetterAuthError(
            'SCIM projection reconciliation requires projection.reconcileUser to be configured.',
          );
        }
        const { provisioningDomainId } = ctx.body;
        let cursor: string | null = null;
        let reconciledUsers = 0;
        let batches = 0;
        for (;;) {
          const page = await findSCIMDomainPage(runtime.store, provisioningDomainId, cursor);
          if (!page) break;
          await runSCIMWrite(async () => {
            const plan = new RequestPlan(runtime.store);
            await planDomainPageReconciliation(runtime, ctx.context, plan, {
              provisioningDomainId,
              page,
              identity: false,
            });
            await plan.commit();
          });
          batches += 1;
          reconciledUsers += page.userIds.length;
          cursor = page.cursorUserId;
          if (!page.hasMore) break;
        }
        return ctx.json({ provisioningDomainId, reconciledUsers, batches });
      },
    ),
    processPendingSCIMProjection: createAuthEndpoint.serverOnly(
      { method: 'POST', body: processPendingProjectionBodySchema },
      async (ctx) =>
        ctx.json(
          await processPendingProjectionPage(runtime, ctx.context.logger, ctx.body.provisioningDomainId),
        ),
    ),
  };
}
