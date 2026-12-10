// SPDX-License-Identifier: MIT
import type { SCIMAuthorizationSource } from './hook-types.ts';
import type { SCIMD1Store } from './request-plan.ts';
import { type SCIMGroup, type SCIMGroupRow, toSCIMGroup } from './scim-group-record.ts';
import { type SCIMUser, type SCIMUserRow, toSCIMUser } from './scim-user-record.ts';
import { quoteIdentifier as q } from './tables.ts';

/** The user-level aggregate that orders every change to one Better Auth user's SCIM state. */
export interface SCIMSubject {
  readonly userId: string;
  profileSourceId: string | null;
  readonly revision: number;
}

/** A persisted role grant with the SCIM source it came from. */
export interface SCIMProjectionGrant {
  readonly scimUserId: string;
  readonly sourceKind: SCIMAuthorizationSource['type'];
  readonly sourceId: string;
  readonly role: string;
  readonly connectionId: string;
  readonly provisioningDomainId: string;
  readonly userId: string;
  readonly sourceValue: string | null;
}

interface GrantRow {
  scim_user_id: string;
  source_kind: 'group';
  source_id: string;
  role: string;
  connection_id: string;
  provisioning_domain_id: string;
  user_id: string;
  source_value: string | null;
}

const membershipKey = (groupId: string, scimUserId: string) => `${groupId}\u0000${scimUserId}`;

/**
 * Everything one request needs to know about a set of Better Auth users to recompute their identity
 * and projection state: their SCIM Users across connections, subjects, Group memberships, the Groups
 * those memberships name, their persisted grants, and which of their connections are retired.
 *
 * It is read as one consistent snapshot (one read batch), then changed in memory as the request
 * decides, so hooks see the state the request's batch will commit.
 */
export class IdentityGraph {
  readonly scimUsers = new Map<string, SCIMUser>();
  readonly subjects = new Map<string, SCIMSubject>();
  readonly groups = new Map<string, SCIMGroup>();
  readonly inactiveConnectionIds = new Set<string>();
  readonly grants: SCIMProjectionGrant[] = [];
  readonly #memberships = new Set<string>();
  readonly #loadedUserIds: ReadonlySet<string>;

  private constructor(userIds: Iterable<string>) {
    this.#loadedUserIds = new Set(userIds);
  }

  /** Reads the graph of these Better Auth users, plus these Groups even when no loaded user is a member. */
  static async load(
    store: SCIMD1Store,
    userIds: readonly string[],
    groupIds: readonly string[] = [],
  ): Promise<IdentityGraph> {
    const graph = new IdentityGraph(userIds);
    const { database, tables } = store;
    const users = JSON.stringify([...new Set(userIds)]);
    const scimUsers = `SELECT id FROM ${q(tables.user)} WHERE user_id IN (SELECT value FROM json_each(?1))`;
    const results = await database.batch<Record<string, unknown>>([
      database
        .prepare(`SELECT * FROM ${q(tables.user)} WHERE user_id IN (SELECT value FROM json_each(?1))`)
        .bind(users),
      database
        .prepare(
          `SELECT user_id, profile_source_id, revision FROM ${q(tables.subject)} WHERE user_id IN (SELECT value FROM json_each(?1))`,
        )
        .bind(users),
      database
        .prepare(
          `SELECT id FROM ${q(tables.connection)} WHERE status <> 'active' AND id IN (SELECT connection_id FROM ${q(tables.user)} WHERE user_id IN (SELECT value FROM json_each(?1)))`,
        )
        .bind(users),
      database
        .prepare(
          `SELECT group_id, scim_user_id FROM ${q(tables.groupMember)} WHERE scim_user_id IN (${scimUsers})`,
        )
        .bind(users),
      database
        .prepare(
          `SELECT * FROM ${q(tables.group)} WHERE id IN (SELECT group_id FROM ${q(tables.groupMember)} WHERE scim_user_id IN (${scimUsers})) OR id IN (SELECT value FROM json_each(?2))`,
        )
        .bind(users, JSON.stringify([...new Set(groupIds)])),
      database
        .prepare(
          `SELECT * FROM ${q(tables.projectionGrant)} WHERE user_id IN (SELECT value FROM json_each(?1))`,
        )
        .bind(users),
    ]);
    // Each result holds the rows of its own SELECT above, typed here per statement.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const rows = <Row>(index: number): Row[] => (results[index]?.results ?? []) as Row[];
    for (const row of rows<SCIMUserRow>(0)) graph.scimUsers.set(row.id, toSCIMUser(row));
    for (const row of rows<{ user_id: string; profile_source_id: string | null; revision: number }>(1)) {
      graph.subjects.set(row.user_id, {
        userId: row.user_id,
        profileSourceId: row.profile_source_id,
        revision: row.revision,
      });
    }
    for (const row of rows<{ id: string }>(2)) graph.inactiveConnectionIds.add(row.id);
    for (const row of rows<{ group_id: string; scim_user_id: string }>(3)) {
      graph.#memberships.add(membershipKey(row.group_id, row.scim_user_id));
    }
    for (const row of rows<SCIMGroupRow>(4)) graph.groups.set(row.id, toSCIMGroup(row));
    for (const row of rows<GrantRow>(5)) {
      graph.grants.push({
        scimUserId: row.scim_user_id,
        sourceKind: row.source_kind,
        sourceId: row.source_id,
        role: row.role,
        connectionId: row.connection_id,
        provisioningDomainId: row.provisioning_domain_id,
        userId: row.user_id,
        sourceValue: row.source_value,
      });
    }
    return graph;
  }

  /** Whether the graph was read for this Better Auth user. */
  includesUser(userId: string): boolean {
    return this.#loadedUserIds.has(userId);
  }

  /** The SCIM Users linked to a Better Auth user whose connections still take part, sorted by id. */
  participatingSources(userId: string, provisioningDomainId?: string): SCIMUser[] {
    return [...this.scimUsers.values()]
      .filter(
        (user) =>
          user.userId === userId &&
          !this.inactiveConnectionIds.has(user.connectionId) &&
          (provisioningDomainId === undefined || user.provisioningDomainId === provisioningDomainId),
      )
      .toSorted((left, right) => left.id.localeCompare(right.id));
  }

  /** The Groups a SCIM User is a direct member of. */
  groupsOf(scimUserId: string): SCIMGroup[] {
    return [...this.groups.values()].filter((group) =>
      this.#memberships.has(membershipKey(group.id, scimUserId)),
    );
  }

  /** Whether a SCIM User is a direct member of a Group. */
  isMember(groupId: string, scimUserId: string): boolean {
    return this.#memberships.has(membershipKey(groupId, scimUserId));
  }

  setMembership(groupId: string, scimUserId: string, member: boolean): void {
    if (member) this.#memberships.add(membershipKey(groupId, scimUserId));
    else this.#memberships.delete(membershipKey(groupId, scimUserId));
  }

  /** Records a SCIM User the request creates or changes. */
  putSCIMUser(user: SCIMUser): void {
    this.scimUsers.set(user.id, user);
  }

  /** Records a SCIM User the request deletes, with its memberships. */
  removeSCIMUser(scimUserId: string): void {
    this.scimUsers.delete(scimUserId);
    for (const key of this.#memberships) {
      if (key.endsWith(`\u0000${scimUserId}`)) this.#memberships.delete(key);
    }
  }

  /** Records a Group the request creates or changes. */
  putGroup(group: SCIMGroup): void {
    this.groups.set(group.id, group);
  }

  /** Records a Group the request deletes, with its memberships. */
  removeGroup(groupId: string): void {
    this.groups.delete(groupId);
    for (const key of this.#memberships) {
      if (key.startsWith(`${groupId}\u0000`)) this.#memberships.delete(key);
    }
  }
}
