// SPDX-License-Identifier: MIT
import { chunkJSONArray } from './d1-limits.ts';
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
  /** SCIM Users the request created, changed or deleted, as it left them, and whether it deleted them. */
  readonly #written = new Map<string, { readonly user: SCIMUser; readonly deleted: boolean }>();
  readonly #newUserIds = new Set<string>();
  /** The SCIM Users as read, before the request changed anything. */
  #before: readonly SCIMUser[] = [];
  /** The retired connections as read, less any the request is retiring itself (see {@link retireConnection}). */
  readonly #beforeInactiveConnectionIds = new Set<string>();

  private constructor(userIds: Iterable<string>) {
    this.#loadedUserIds = new Set(userIds);
  }

  /**
   * Reads the graph of these Better Auth users, plus these Groups even when no loaded user is a
   * member, in one read batch: the user ids are bound as JSON in chunks, five reads per chunk.
   */
  static async load(
    store: SCIMD1Store,
    userIds: readonly string[],
    groupIds: readonly string[] = [],
  ): Promise<IdentityGraph> {
    const graph = new IdentityGraph(userIds);
    const { database, tables } = store;
    const inUsers = 'IN (SELECT value FROM json_each(?))';
    const scimUsers = `SELECT id FROM ${q(tables.user)} WHERE user_id ${inUsers}`;
    const reads = [
      `SELECT * FROM ${q(tables.user)} WHERE user_id ${inUsers}`,
      `SELECT user_id, profile_source_id, revision FROM ${q(tables.subject)} WHERE user_id ${inUsers}`,
      `SELECT id FROM ${q(tables.connection)} WHERE status <> 'active' AND id IN (SELECT connection_id FROM ${q(tables.user)} WHERE user_id ${inUsers})`,
      `SELECT group_id, scim_user_id FROM ${q(tables.groupMember)} WHERE scim_user_id IN (${scimUsers})`,
      `SELECT * FROM ${q(tables.group)} WHERE id IN (SELECT group_id FROM ${q(tables.groupMember)} WHERE scim_user_id IN (${scimUsers}))`,
      `SELECT * FROM ${q(tables.projectionGrant)} WHERE user_id ${inUsers}`,
    ];
    const userChunks = chunkJSONArray([...new Set(userIds)]);
    const groupChunks = chunkJSONArray([...new Set(groupIds)]);
    const statements = [
      ...userChunks.flatMap((chunk) => reads.map((sql) => database.prepare(sql).bind(chunk))),
      ...groupChunks.map((chunk) =>
        database.prepare(`SELECT * FROM ${q(tables.group)} WHERE id ${inUsers}`).bind(chunk),
      ),
    ];
    if (statements.length === 0) return graph;
    const results = await database.batch<Record<string, unknown>>(statements);
    // Each result holds the rows of its own SELECT above, typed here per read.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const rowsOf = <Row>(index: number): Row[] => (results[index]?.results ?? []) as Row[];
    const rows = <Row>(read: number): Row[] =>
      userChunks.flatMap((_, chunk) => rowsOf<Row>(chunk * reads.length + read));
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
    const groupRows = [
      ...rows<SCIMGroupRow>(4),
      ...groupChunks.flatMap((_, chunk) => rowsOf<SCIMGroupRow>(userChunks.length * reads.length + chunk)),
    ];
    for (const row of groupRows) graph.groups.set(row.id, toSCIMGroup(row));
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
    graph.#before = [...graph.scimUsers.values()];
    for (const id of graph.inactiveConnectionIds) graph.#beforeInactiveConnectionIds.add(id);
    return graph;
  }

  /**
   * Records that the request is retiring this connection (decommissioning it), so its SCIM Users
   * count as taking part in the state before the request even though it already reads as retired.
   */
  retireConnection(connectionId: string): void {
    this.#beforeInactiveConnectionIds.delete(connectionId);
  }

  /**
   * Whether the Better Auth user was inactive before the request: it had SCIM Users (in the
   * provisioning domain, when given), retired connections' included, and none of them was an active
   * one on a connection still taking part. A user with no SCIM User yet was not inactive, and a user
   * whose sources were all on connections retired before this request stays inactive.
   */
  wasInactive(userId: string, provisioningDomainId?: string): boolean {
    const before = this.#before.filter(
      (user) =>
        user.userId === userId &&
        (provisioningDomainId === undefined || user.provisioningDomainId === provisioningDomainId),
    );
    return (
      before.length > 0 &&
      !before.some((user) => user.active && !this.#beforeInactiveConnectionIds.has(user.connectionId))
    );
  }

  /**
   * Whether the request makes the user inactive (in the provisioning domain, when given): it is
   * inactive now, existed before the request, and was not already inactive.
   */
  isDeactivated(userId: string, active: boolean, provisioningDomainId?: string): boolean {
    return !active && !this.isNewUser(userId) && !this.wasInactive(userId, provisioningDomainId);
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
    this.#written.set(user.id, { user, deleted: false });
  }

  /** Records that the request creates this Better Auth user. */
  markNewUser(userId: string): void {
    this.#newUserIds.add(userId);
  }

  /** Whether the request creates this Better Auth user. */
  isNewUser(userId: string): boolean {
    return this.#newUserIds.has(userId);
  }

  /** The SCIM Users of a Better Auth user that the request created, changed or deleted, sorted by id. */
  writtenSources(userId: string): { readonly user: SCIMUser; readonly deleted: boolean }[] {
    return [...this.#written.values()]
      .filter((entry) => entry.user.userId === userId)
      .toSorted((left, right) => left.user.id.localeCompare(right.user.id));
  }

  /** Records a SCIM User the request deletes, with its memberships. */
  removeSCIMUser(scimUserId: string): void {
    const removed = this.scimUsers.get(scimUserId);
    if (removed) this.#written.set(scimUserId, { user: removed, deleted: true });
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
