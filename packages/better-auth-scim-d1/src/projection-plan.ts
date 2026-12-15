// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/projection.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMOptions } from './configuration.ts';
import { prepareChunked } from './d1-limits.ts';
import { createSCIMReadContext, createSCIMReconcileContext, planHookStatements } from './hook-context.ts';
import { selectReconciledProfile } from './hook-profile.ts';
import type { SCIMAuthorizationSource, SCIMIdentitySource, SCIMProjectedRoleGrant } from './hook-types.ts';
import type { IdentityGraph, SCIMProjectionGrant } from './identity-graph.ts';
import type { RequestPlan } from './request-plan.ts';
import { createScopedKey } from './resource-key.ts';
import { runSCIMApplicationCallback } from './scim-error.ts';
import { quoteIdentifier as q } from './tables.ts';

interface DesiredGrant extends SCIMProjectionGrant {
  readonly source: SCIMAuthorizationSource;
  readonly grantKey: string;
}

function normalizeMappedRoles(roles?: readonly string[]): string[] {
  if (!roles) return [];
  return [...new Set(roles.map((role) => role.trim()).filter(Boolean))];
}

const grantIdentity = (grant: Pick<SCIMProjectionGrant, 'scimUserId' | 'sourceKind' | 'sourceId' | 'role'>) =>
  JSON.stringify([grant.scimUserId, grant.sourceKind, grant.sourceId, grant.role]);

async function buildDesiredGrants(
  options: SCIMOptions,
  plan: RequestPlan,
  graph: IdentityGraph,
  input: { provisioningDomainId: string; userId: string; activeSources: readonly SCIMIdentitySource[] },
): Promise<DesiredGrant[]> {
  const roles = options.projection?.roles;
  if (!roles || input.activeSources.length === 0) return [];
  const context = createSCIMReadContext(plan.store);
  const desired = new Map<string, DesiredGrant>();
  const existence = new Map<string, boolean>();
  for (const scimUser of input.activeSources) {
    for (const group of graph.groupsOf(scimUser.id)) {
      if (
        group.connectionId !== scimUser.connectionId ||
        group.provisioningDomainId !== input.provisioningDomainId
      ) {
        continue;
      }
      const source = {
        type: 'group',
        id: group.id,
        ...(group.externalId ? { externalId: group.externalId } : {}),
        displayName: group.displayName,
      } as const satisfies SCIMAuthorizationSource;
      const mapped = await runSCIMApplicationCallback(
        async () =>
          normalizeMappedRoles(
            await roles.map(
              {
                connectionId: scimUser.connectionId,
                provisioningDomainId: input.provisioningDomainId,
                scimUserId: scimUser.id,
                userId: input.userId,
                source,
              },
              context,
            ),
          ),
        'SCIM role mapping failed',
      );
      for (const role of mapped) {
        const existenceKey = JSON.stringify([scimUser.connectionId, input.provisioningDomainId, role]);
        let exists = existence.get(existenceKey);
        if (exists === undefined) {
          exists = await runSCIMApplicationCallback(
            () =>
              roles.exists(
                {
                  connectionId: scimUser.connectionId,
                  provisioningDomainId: input.provisioningDomainId,
                  role,
                },
                context,
              ),
            'SCIM role validation failed',
          );
          existence.set(existenceKey, exists);
        }
        if (!exists) continue;
        const grant = {
          scimUserId: scimUser.id,
          sourceKind: source.type,
          sourceId: source.id,
          role,
          connectionId: scimUser.connectionId,
          provisioningDomainId: input.provisioningDomainId,
          userId: input.userId,
          sourceValue: source.externalId ?? source.displayName,
        };
        desired.set(grantIdentity(grant), {
          ...grant,
          source,
          grantKey: createScopedKey([
            'scim-projection-grant',
            scimUser.connectionId,
            scimUser.id,
            source.type,
            source.id,
            role,
          ]),
        });
      }
    }
  }
  return [...desired.values()];
}

const field = (index: number) => `json_extract(value, '$[${index}]')`;

/** Records a grant diff as set-based statements, one delete and one insert per chunk of grants. */
function planGrantChanges(
  plan: RequestPlan,
  existing: readonly SCIMProjectionGrant[],
  desired: readonly DesiredGrant[],
): void {
  const table = q(plan.store.tables.projectionGrant);
  const desiredKeys = new Set(desired.map(grantIdentity));
  const existingKeys = new Set(existing.map(grantIdentity));
  const removed = existing.filter((grant) => !desiredKeys.has(grantIdentity(grant)));
  const added = desired.filter((grant) => !existingKeys.has(grantIdentity(grant)));
  const { database } = plan.store;
  plan.add(
    ...prepareChunked(
      database,
      `DELETE FROM ${table} WHERE (scim_user_id, source_kind, source_id, role) IN (SELECT ${[0, 1, 2, 3].map(field).join(', ')} FROM json_each(?))`,
      removed.map((grant) => [grant.scimUserId, grant.sourceKind, grant.sourceId, grant.role]),
      (chunk) => [chunk],
    ),
    ...prepareChunked(
      database,
      `INSERT INTO ${table} (scim_user_id, source_kind, source_id, role, connection_id, provisioning_domain_id, user_id, source_value, created_at, updated_at) SELECT ${[0, 1, 2, 3, 4, 5, 6, 7].map(field).join(', ')}, ?, ? FROM json_each(?)`,
      added.map((grant) => [
        grant.scimUserId,
        grant.sourceKind,
        grant.sourceId,
        grant.role,
        grant.connectionId,
        grant.provisioningDomainId,
        grant.userId,
        grant.sourceValue,
      ]),
      (chunk) => [plan.timestamp, plan.timestamp, chunk],
    ),
  );
}

/**
 * Recomputes one Better Auth user's complete projection state in one provisioning domain from the
 * graph (which already holds the request's changes): the role grants its active SCIM Users' Group
 * memberships map to, persisted as a diff, and the statements `projection.reconcileUser` returns.
 */
export async function planProjectionReconciliation(
  options: SCIMOptions,
  plan: RequestPlan,
  graph: IdentityGraph,
  input: { provisioningDomainId: string; userId: string },
): Promise<void> {
  const sources = graph.participatingSources(input.userId, input.provisioningDomainId);
  const activeSources = sources.filter((source) => source.active);
  const desired = await buildDesiredGrants(options, plan, graph, { ...input, activeSources });
  const existing = graph.grants.filter(
    (grant) => grant.userId === input.userId && grant.provisioningDomainId === input.provisioningDomainId,
  );
  planGrantChanges(plan, existing, desired);
  const projection = options.projection;
  if (!projection) return;
  const grants: SCIMProjectedRoleGrant[] = desired
    .toSorted((left, right) => left.grantKey.localeCompare(right.grantKey))
    .map((grant) => ({ source: grant.source, role: grant.role }));
  const active = activeSources.length > 0;
  const state = {
    provisioningDomainId: input.provisioningDomainId,
    userId: input.userId,
    active,
    deactivated: graph.isDeactivated(input.userId, active, input.provisioningDomainId),
    ...selectReconciledProfile(graph, input.userId, sources, input.provisioningDomainId),
    sources: sources.map((source) => ({
      id: source.id,
      connectionId: source.connectionId,
      provisioningDomainId: source.provisioningDomainId,
      active: source.active,
    })),
    grants,
  };
  await planHookStatements(
    plan,
    () => projection.reconcileUser(state, createSCIMReconcileContext(plan, input.userId)),
    'SCIM projection reconciliation failed',
  );
}
