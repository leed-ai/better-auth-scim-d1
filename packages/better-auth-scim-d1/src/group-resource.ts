// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/group-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMAttributeProjection, SCIMCollectionQueryInput } from './collection-query-types.ts';
import { parseSCIMAttributeProjection } from './collection-query.ts';
import { prepareChunked } from './d1-limits.ts';
import { SCIM_MAX_GROUP_MEMBERS } from './group-schemas.ts';
import type { SCIMD1Store } from './request-plan.ts';
import { projectSCIMResourceAttributes } from './resource-attribute-projection.ts';
import { SCIM_RESOURCE_SCHEMA_REGISTRY } from './resource-schema-registry.ts';
import type { SCIMFilterColumn } from './scim-filter-sql.ts';
import type { SCIMGroupFilterAttribute } from './scim-filter.ts';
import { createSCIMError } from './scim-error.ts';
import type { SCIMGroup } from './scim-group-record.ts';
import { getResourceURL } from './scim-metadata.ts';
import { quoteIdentifier as q } from './tables.ts';

const SCIM_GROUP_SCHEMA = SCIM_RESOURCE_SCHEMA_REGISTRY.Group.schemaId;

/** How each filterable Group attribute is stored. */
export const SCIM_GROUP_FILTER_COLUMNS: Readonly<Record<SCIMGroupFilterAttribute, SCIMFilterColumn>> = {
  id: { sql: 'id', storage: 'exact' },
  displayName: { sql: 'display_name_key', storage: 'lowercase' },
  externalId: { sql: 'external_id', storage: 'exact' },
};

export function requireGroupAttributeProjection(input: SCIMCollectionQueryInput): SCIMAttributeProjection {
  const projection = parseSCIMAttributeProjection('Group', input);
  if (!projection.ok) {
    throw createSCIMError('BAD_REQUEST', {
      detail: projection.error.detail,
      scimType: projection.error.scimType,
    });
  }
  return projection.value;
}

function createGroupResourceBase(baseURL: string, group: SCIMGroup) {
  return {
    schemas: [SCIM_GROUP_SCHEMA],
    id: group.id,
    ...(group.externalId ? { externalId: group.externalId } : {}),
    displayName: group.displayName,
    meta: {
      resourceType: 'Group',
      created: group.createdAt,
      lastModified: group.updatedAt,
      location: getResourceURL(`/scim/v2/Groups/${encodeURIComponent(group.id)}`, baseURL),
    },
  };
}

export function groupLocation(baseURL: string, group: SCIMGroup): string {
  return createGroupResourceBase(baseURL, group).meta.location;
}

function projectionRequestsGroupMembers(projection: SCIMAttributeProjection): boolean {
  if (projection.mode === 'default') return true;
  if (projection.mode === 'exclude') return !projection.excludedAttributes.has('members');
  return [...projection.attributes].some(
    (attribute) => attribute === 'members' || attribute.startsWith('members.'),
  );
}

interface MemberRow {
  group_id: string;
  scim_user_id: string;
  display_name: string;
}

/** The Group resources for these Groups, with their members when the projection asks for them. */
export async function createProjectedGroupResources(
  store: SCIMD1Store,
  baseURL: string,
  groups: readonly SCIMGroup[],
  projection: SCIMAttributeProjection,
) {
  const membersByGroup = new Map<string, MemberRow[]>();
  if (groups.length > 0 && projectionRequestsGroupMembers(projection)) {
    const pages = await store.database.batch<MemberRow>(
      prepareChunked(
        store.database,
        `SELECT m.group_id, m.scim_user_id, u.display_name FROM ${q(store.tables.groupMember)} m JOIN ${q(store.tables.user)} u ON u.id = m.scim_user_id WHERE m.group_id IN (SELECT value FROM json_each(?)) ORDER BY m.created_at, m.scim_user_id`,
        groups.map((group) => group.id),
        (chunk) => [chunk],
      ),
    );
    for (const row of pages.flatMap(({ results }) => results)) {
      const members = membersByGroup.get(row.group_id) ?? [];
      members.push(row);
      membersByGroup.set(row.group_id, members);
    }
  }
  return groups.map((group) => {
    const members = membersByGroup.get(group.id) ?? [];
    if (members.length > SCIM_MAX_GROUP_MEMBERS) {
      throw createSCIMError('INTERNAL_SERVER_ERROR', {
        detail: 'Persisted SCIM Group membership exceeds the server limit',
      });
    }
    return projectSCIMResourceAttributes(
      {
        ...createGroupResourceBase(baseURL, group),
        members: members.map((member) => ({
          value: member.scim_user_id,
          $ref: getResourceURL(`/scim/v2/Users/${encodeURIComponent(member.scim_user_id)}`, baseURL),
          display: member.display_name,
          type: 'User' as const,
        })),
      },
      projection,
    );
  });
}

/** The Group resource for one Group. */
export async function createProjectedGroupResource(
  store: SCIMD1Store,
  baseURL: string,
  group: SCIMGroup,
  projection: SCIMAttributeProjection,
) {
  const [resource] = await createProjectedGroupResources(store, baseURL, [group], projection);
  if (!resource) throw new TypeError('A Group resource is rendered for every Group');
  return resource;
}
