// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/managed-connections.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { createAuthEndpoint } from 'better-auth/api';

import { assertCredentialPolicy } from './managed-connection-endpoints.ts';
import {
  createManagedConflictError,
  createManagedCreationRequestConflictError,
  createManagedNotFoundError,
  findManagedConnection,
  findManagedConnectionByCreationRequestId,
  getManagedConnectionState,
  activeSlotKey,
  inactiveSlotKey,
  listManagedCredentials,
  planCredentialInsert,
  planManagedConnectionEvent,
  planManagedConnectionRevision,
  toManagedConnection,
  toManagedCredential,
} from './managed-connection-store.ts';
import {
  createManagedConnectionBodySchema,
  planManagedAdditionalStatements,
  revokeManagedCredentialBodySchema,
  rotateManagedCredentialBodySchema,
} from './managed-credential-requests.ts';
import {
  createManagedToken,
  digestManagedToken,
  generateOpaqueIdentifier,
  type ResolvedManagedConnectionOptions,
  SCIM_MANAGED_CONNECTION_ID_PREFIX,
  SCIM_MANAGED_CREDENTIAL_ID_PREFIX,
} from './managed-credentials.ts';
import { RequestPlan, type SCIMD1Store } from './request-plan.ts';
import { quoteIdentifier as q } from './tables.ts';
import { runSCIMWrite } from './write-attempts.ts';

const MANAGED_WRITE_ATTEMPTS = 5;

const conflictError = (message: string) => () => createManagedConflictError(message);

/** The server-only endpoints that issue, rotate and revoke managed credentials. */
export function createManagedCredentialEndpoints(
  store: SCIMD1Store,
  requireOptions: () => ResolvedManagedConnectionOptions,
) {
  return {
    createSCIMManagedConnection: createAuthEndpoint.serverOnly(
      { method: 'POST', body: createManagedConnectionBodySchema, metadata: { noStore: true } },
      async (ctx) => {
        const options = requireOptions();
        assertCredentialPolicy(ctx.body);
        const connectionId = generateOpaqueIdentifier(SCIM_MANAGED_CONNECTION_ID_PREFIX);
        const credentialId = generateOpaqueIdentifier(SCIM_MANAGED_CREDENTIAL_ID_PREFIX);
        const token = createManagedToken(credentialId);
        const digest = await digestManagedToken(token, options);
        const created = await runSCIMWrite(
          async () => {
            if (await findManagedConnectionByCreationRequestId(store, ctx.body.creationRequestId)) {
              throw createManagedCreationRequestConflictError();
            }
            const plan = new RequestPlan(store);
            plan.add(
              plan.prepare(
                `INSERT INTO ${q(store.tables.managedConnection)} (id, creation_request_id, provisioning_domain_id, status, revision, created_at, created_by) VALUES (?, ?, ?, 'active', 2, ?, ?)`,
                connectionId,
                ctx.body.creationRequestId,
                ctx.body.provisioningDomainId,
                plan.timestamp,
                ctx.body.actorId,
              ),
            );
            planCredentialInsert(plan, {
              ...ctx.body,
              connectionId,
              credentialId,
              digest,
              slotIndex: 0,
            });
            const event = { connectionId, actorId: ctx.body.actorId };
            planManagedConnectionEvent(plan, { ...event, sequence: 1, type: 'connection.created' });
            planManagedConnectionEvent(plan, {
              ...event,
              sequence: 2,
              type: 'credential.issued',
              credentialId,
            });
            await planManagedAdditionalStatements(plan, ctx.body.additionalStatements, {
              operation: 'create',
              connectionId,
              credentialId,
              provisioningDomainId: ctx.body.provisioningDomainId,
              actorId: ctx.body.actorId,
            });
            await plan.commit();
            return plan.now;
          },
          { conflictError: () => createManagedCreationRequestConflictError() },
        );
        const connection = await findManagedConnection(store, connectionId, ctx.body.provisioningDomainId);
        const [credential] = await listManagedCredentials(store, connectionId);
        if (!connection || !credential) throw createManagedNotFoundError();
        return ctx.json({
          connection: toManagedConnection(connection),
          credential: toManagedCredential(credential, created),
          token,
        });
      },
    ),
    rotateSCIMManagedCredential: createAuthEndpoint.serverOnly(
      { method: 'POST', body: rotateManagedCredentialBodySchema, metadata: { noStore: true } },
      async (ctx) => {
        const options = requireOptions();
        assertCredentialPolicy(ctx.body);
        const credentialId = generateOpaqueIdentifier(SCIM_MANAGED_CREDENTIAL_ID_PREFIX);
        const token = createManagedToken(credentialId);
        const digest = await digestManagedToken(token, options);
        const rotatedAt = await runSCIMWrite(
          async () => {
            const connection = await findManagedConnection(
              store,
              ctx.body.connectionId,
              ctx.body.provisioningDomainId,
            );
            if (!connection) throw createManagedNotFoundError();
            if (connection.status !== 'active') {
              throw createManagedConflictError('Managed SCIM connection is not active');
            }
            const plan = new RequestPlan(store);
            const sequence = planManagedConnectionRevision(plan, connection);
            const active = await listManagedCredentials(store, connection.id, "AND status = 'active'");
            const liveSlotKeys = new Set<string>();
            for (const credential of active) {
              if (new Date(credential.expires_at).getTime() > plan.now.getTime()) {
                liveSlotKeys.add(credential.active_slot_key);
                continue;
              }
              plan.add(
                plan.prepare(
                  `UPDATE ${q(store.tables.managedCredential)} SET status = 'expired', active_slot_key = ? WHERE id = ? AND status = 'active'`,
                  inactiveSlotKey(credential.id),
                  credential.id,
                ),
              );
            }
            if (liveSlotKeys.size >= options.maxActiveCredentials) {
              throw createManagedConflictError(
                'Managed SCIM connection has the maximum number of active credentials',
              );
            }
            let slotIndex: number | undefined;
            for (let candidate = 0; candidate < options.maxActiveCredentials; candidate += 1) {
              if (!liveSlotKeys.has(activeSlotKey(connection.id, candidate))) {
                slotIndex = candidate;
                break;
              }
            }
            if (slotIndex === undefined) {
              throw createManagedConflictError(
                'Managed SCIM connection has the maximum number of active credentials',
              );
            }
            planCredentialInsert(plan, {
              ...ctx.body,
              connectionId: connection.id,
              credentialId,
              digest,
              slotIndex,
            });
            planManagedConnectionEvent(plan, {
              connectionId: connection.id,
              sequence,
              type: 'credential.rotated',
              actorId: ctx.body.actorId,
              credentialId,
            });
            await planManagedAdditionalStatements(plan, ctx.body.additionalStatements, {
              operation: 'rotate',
              connectionId: connection.id,
              credentialId,
              provisioningDomainId: ctx.body.provisioningDomainId,
              actorId: ctx.body.actorId,
            });
            await plan.commit();
            return plan.now;
          },
          {
            attempts: MANAGED_WRITE_ATTEMPTS,
            conflictError: conflictError(
              'Managed SCIM connection changed repeatedly during credential rotation',
            ),
          },
        );
        const connection = await findManagedConnection(
          store,
          ctx.body.connectionId,
          ctx.body.provisioningDomainId,
        );
        if (!connection) throw createManagedNotFoundError();
        const issued = (await listManagedCredentials(store, connection.id)).find(
          ({ id }) => id === credentialId,
        );
        if (!issued) throw createManagedNotFoundError();
        return ctx.json({
          connection: toManagedConnection(connection),
          credential: toManagedCredential(issued, rotatedAt),
          token,
        });
      },
    ),
    revokeSCIMManagedCredential: createAuthEndpoint.serverOnly(
      { method: 'POST', body: revokeManagedCredentialBodySchema },
      async (ctx) => {
        requireOptions();
        await runSCIMWrite(
          async () => {
            const connection = await findManagedConnection(
              store,
              ctx.body.connectionId,
              ctx.body.provisioningDomainId,
            );
            if (!connection) throw createManagedNotFoundError();
            const credential = (await listManagedCredentials(store, connection.id)).find(
              ({ id }) => id === ctx.body.credentialId,
            );
            if (!credential) throw createManagedNotFoundError();
            if (credential.status === 'revoked') return;
            if (connection.status !== 'active' || credential.status !== 'active') {
              throw createManagedConflictError('Managed SCIM credential is not active');
            }
            const plan = new RequestPlan(store);
            const sequence = planManagedConnectionRevision(plan, connection);
            const table = q(store.tables.managedCredential);
            plan.expect(`EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND status = 'active')`, credential.id);
            plan.add(
              plan.prepare(
                `UPDATE ${table} SET status = 'revoked', active_slot_key = ?, revoked_at = ?, revoked_by = ? WHERE id = ?`,
                inactiveSlotKey(credential.id),
                plan.timestamp,
                ctx.body.actorId,
                credential.id,
              ),
            );
            planManagedConnectionEvent(plan, {
              connectionId: connection.id,
              sequence,
              type: 'credential.revoked',
              actorId: ctx.body.actorId,
              credentialId: credential.id,
            });
            await planManagedAdditionalStatements(plan, ctx.body.additionalStatements, {
              operation: 'revoke',
              connectionId: connection.id,
              credentialId: credential.id,
              provisioningDomainId: ctx.body.provisioningDomainId,
              actorId: ctx.body.actorId,
            });
            await plan.commit();
          },
          {
            attempts: MANAGED_WRITE_ATTEMPTS,
            conflictError: conflictError(
              'Managed SCIM connection changed repeatedly during credential revocation',
            ),
          },
        );
        const connection = await findManagedConnection(
          store,
          ctx.body.connectionId,
          ctx.body.provisioningDomainId,
        );
        if (!connection) throw createManagedNotFoundError();
        return ctx.json(await getManagedConnectionState(store, connection));
      },
    ),
  };
}
