// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/managed-connections.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { createAuthEndpoint } from 'better-auth/api';
import * as z from 'zod';

import { decommissionSCIMConnection } from './connection-decommission.ts';
import {
  actorIdSchema,
  managedConnectionIdSchema,
  provisioningDomainIdSchema,
} from './managed-connection-endpoints.ts';
import {
  createManagedConflictError,
  createManagedNotFoundError,
  findManagedConnection,
  getManagedConnectionState,
  inactiveSlotKey,
  listManagedCredentials,
  type ManagedConnectionRow,
  planManagedConnectionEvent,
  planManagedConnectionRevision,
} from './managed-connection-store.ts';
import { RequestPlan } from './request-plan.ts';
import type { SCIMRuntime } from './scim-runtime.ts';
import { quoteIdentifier as q } from './tables.ts';
import { runSCIMWrite } from './write-attempts.ts';

const MANAGED_WRITE_ATTEMPTS = 5;

const decommissionManagedConnectionBodySchema = z.object({
  connectionId: managedConnectionIdSchema,
  provisioningDomainId: provisioningDomainIdSchema,
  actorId: actorIdSchema,
});
type DecommissionInput = z.infer<typeof decommissionManagedConnectionBodySchema>;

async function requireConnection(
  runtime: SCIMRuntime,
  input: DecommissionInput,
): Promise<ManagedConnectionRow> {
  const connection = await findManagedConnection(
    runtime.store,
    input.connectionId,
    input.provisioningDomainId,
  );
  if (!connection) throw createManagedNotFoundError();
  return connection;
}

/** Stops the connection and every active credential in one batch, recording the event. */
async function beginDecommission(
  runtime: SCIMRuntime,
  input: DecommissionInput,
): Promise<ManagedConnectionRow> {
  await runSCIMWrite(
    async () => {
      const connection = await requireConnection(runtime, input);
      if (connection.status !== 'active') return;
      const plan = new RequestPlan(runtime.store);
      const sequence = planManagedConnectionRevision(plan, connection, {
        status: 'decommissioning',
        decommission_started_at: plan.timestamp,
        decommission_started_by: input.actorId,
      });
      const table = q(runtime.store.tables.managedCredential);
      for (const credential of await listManagedCredentials(
        runtime.store,
        connection.id,
        "AND status = 'active'",
      )) {
        plan.add(
          plan.prepare(
            `UPDATE ${table} SET status = 'decommissioned', active_slot_key = ?, decommissioned_at = ? WHERE id = ? AND status = 'active'`,
            inactiveSlotKey(credential.id),
            plan.timestamp,
            credential.id,
          ),
        );
      }
      planManagedConnectionEvent(plan, {
        connectionId: connection.id,
        sequence,
        type: 'connection.decommissioning',
        actorId: input.actorId,
      });
      await plan.commit();
    },
    {
      attempts: MANAGED_WRITE_ATTEMPTS,
      conflictError: () =>
        createManagedConflictError('Managed SCIM connection changed repeatedly while decommissioning began'),
    },
  );
  return await requireConnection(runtime, input);
}

async function completeDecommission(
  runtime: SCIMRuntime,
  input: DecommissionInput,
): Promise<ManagedConnectionRow> {
  await runSCIMWrite(
    async () => {
      const connection = await requireConnection(runtime, input);
      if (connection.status === 'decommissioned') return;
      if (connection.status !== 'decommissioning') {
        throw createManagedConflictError('Managed SCIM connection did not begin decommissioning');
      }
      const plan = new RequestPlan(runtime.store);
      const sequence = planManagedConnectionRevision(plan, connection, {
        status: 'decommissioned',
        decommissioned_at: plan.timestamp,
        decommissioned_by: input.actorId,
      });
      planManagedConnectionEvent(plan, {
        connectionId: connection.id,
        sequence,
        type: 'connection.decommissioned',
        actorId: input.actorId,
      });
      await plan.commit();
    },
    {
      attempts: MANAGED_WRITE_ATTEMPTS,
      conflictError: () =>
        createManagedConflictError(
          'Managed SCIM connection changed repeatedly while decommissioning completed',
        ),
    },
  );
  return await requireConnection(runtime, input);
}

/** The server-only endpoint that retires a managed connection. */
export function createManagedDecommissionEndpoint(runtime: SCIMRuntime, requireManaged: () => void) {
  return createAuthEndpoint.serverOnly(
    { method: 'POST', body: decommissionManagedConnectionBodySchema },
    async (ctx) => {
      requireManaged();
      const started = await beginDecommission(runtime, ctx.body);
      if (started.status === 'decommissioned') {
        return ctx.json({
          ...(await getManagedConnectionState(runtime.store, started)),
          decommission: { status: 'complete' as const, retryAfter: null },
        });
      }
      const result = await decommissionSCIMConnection(runtime, ctx.context, {
        connectionId: started.id,
        provisioningDomainId: started.provisioning_domain_id,
      });
      if (result.status !== 'complete') {
        return ctx.json({
          ...(await getManagedConnectionState(runtime.store, started)),
          decommission: result,
        });
      }
      const completed = await completeDecommission(runtime, ctx.body);
      return ctx.json({
        ...(await getManagedConnectionState(runtime.store, completed)),
        decommission: result,
      });
    },
  );
}
