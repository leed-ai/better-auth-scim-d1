// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/managed-connections.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { APIError, createAuthEndpoint } from 'better-auth/api';
import * as z from 'zod';

import {
  createManagedNotFoundError,
  findManagedConnection,
  getManagedConnectionState,
  type ManagedConnectionRow,
  type SCIMManagedConnectionEvent,
  type SCIMManagedConnectionEventType,
  toManagedConnection,
} from './managed-connection-store.ts';
import { SCIM_MANAGED_CONNECTION_ID_PREFIX, scimScopeSchema } from './managed-credentials.ts';
import type { SCIMD1Store } from './request-plan.ts';
import { quoteIdentifier as q } from './tables.ts';

const SCIM_MANAGED_DEFAULT_EVENT_LIMIT = 100;
const SCIM_MANAGED_MAX_EVENT_LIMIT = 100;

export const provisioningDomainIdSchema = z.string().trim().min(1).max(255);
export const managedConnectionIdSchema = z.string().startsWith(SCIM_MANAGED_CONNECTION_ID_PREFIX).max(255);
export const actorIdSchema = z.string().trim().min(1).max(255);
export const credentialPolicySchema = {
  scopes: z.array(scimScopeSchema).min(1).readonly(),
  expiresAt: z.date(),
};

const listManagedConnectionsBodySchema = z.object({ provisioningDomainId: provisioningDomainIdSchema });
export const getManagedConnectionBodySchema = z.object({
  connectionId: managedConnectionIdSchema,
  provisioningDomainId: provisioningDomainIdSchema,
});
const listManagedConnectionEventsBodySchema = getManagedConnectionBodySchema.extend({
  limit: z
    .number()
    .int()
    .min(1)
    .max(SCIM_MANAGED_MAX_EVENT_LIMIT)
    .optional()
    .default(SCIM_MANAGED_DEFAULT_EVENT_LIMIT),
  offset: z.number().int().min(0).optional().default(0),
  sortDirection: z.enum(['asc', 'desc']).optional(),
});

/** Rejects a credential policy whose expiry is not in the future or whose scopes repeat. */
export function assertCredentialPolicy(policy: { scopes: readonly string[]; expiresAt: Date }): void {
  if (policy.expiresAt.getTime() <= Date.now()) {
    throw new APIError('BAD_REQUEST', { message: 'Managed SCIM credential expiry must be in the future' });
  }
  if (new Set(policy.scopes).size !== policy.scopes.length) {
    throw new APIError('BAD_REQUEST', { message: 'Managed SCIM credential scopes must be unique' });
  }
}

interface EventRow {
  sequence: number;
  type: SCIMManagedConnectionEventType;
  actor_id: string;
  credential_id: string | null;
  created_at: string;
}

/** The read-only, server-only managed connection endpoints. */
export function createManagedConnectionReadEndpoints(store: SCIMD1Store, requireManaged: () => void) {
  return {
    listSCIMManagedConnections: createAuthEndpoint.serverOnly(
      { method: 'POST', body: listManagedConnectionsBodySchema },
      async (ctx) => {
        requireManaged();
        const { results } = await store.database
          .prepare(
            `SELECT * FROM ${q(store.tables.managedConnection)} WHERE provisioning_domain_id = ? ORDER BY created_at DESC, id DESC`,
          )
          .bind(ctx.body.provisioningDomainId)
          .all<ManagedConnectionRow>();
        return ctx.json({ connections: results.map((connection) => toManagedConnection(connection)) });
      },
    ),
    getSCIMManagedConnection: createAuthEndpoint.serverOnly(
      { method: 'POST', body: getManagedConnectionBodySchema },
      async (ctx) => {
        requireManaged();
        const connection = await findManagedConnection(
          store,
          ctx.body.connectionId,
          ctx.body.provisioningDomainId,
        );
        if (!connection) throw createManagedNotFoundError();
        return ctx.json(await getManagedConnectionState(store, connection));
      },
    ),
    listSCIMManagedConnectionEvents: createAuthEndpoint.serverOnly(
      { method: 'POST', body: listManagedConnectionEventsBodySchema },
      async (ctx) => {
        requireManaged();
        const connection = await findManagedConnection(
          store,
          ctx.body.connectionId,
          ctx.body.provisioningDomainId,
        );
        if (!connection) throw createManagedNotFoundError();
        const { limit, offset, sortDirection } = ctx.body;
        const table = q(store.tables.managedConnectionEvent);
        const direction = sortDirection === 'asc' ? 'ASC' : 'DESC';
        const [page, total] = await store.database.batch<EventRow | { total: number }>([
          store.database
            .prepare(
              `SELECT sequence, type, actor_id, credential_id, created_at FROM ${table} WHERE connection_id = ? ORDER BY sequence ${direction} LIMIT ? OFFSET ?`,
            )
            .bind(connection.id, limit, offset),
          store.database
            .prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE connection_id = ?`)
            .bind(connection.id),
        ]);
        const events = (page?.results ?? []).filter((row): row is EventRow => 'sequence' in row);
        const ordered = sortDirection === undefined ? events.toReversed() : events;
        const counted = total?.results[0];
        return ctx.json({
          events: ordered.map((event): SCIMManagedConnectionEvent => ({
            sequence: event.sequence,
            type: event.type,
            actorId: event.actor_id,
            credentialId: event.credential_id,
            createdAt: new Date(event.created_at),
          })),
          limit,
          offset,
          total: counted && 'total' in counted ? counted.total : 0,
        });
      },
    ),
  };
}
