// SPDX-License-Identifier: MIT
import type { SCIMReconciledProfile, SCIMUserProfile } from './hook-types.ts';
import type { IdentityGraph } from './identity-graph.ts';
import type { SCIMUser } from './scim-user-record.ts';
import { readSCIMUserAttributes } from './user-attributes.ts';

/** The profile hooks see for one SCIM User; one the request deleted reports itself inactive. */
export function createSCIMUserProfile(user: SCIMUser, deleted = false): SCIMUserProfile {
  const { name } = readSCIMUserAttributes(user);
  return {
    scimUserId: user.id,
    connectionId: user.connectionId,
    userName: user.userName,
    email: user.primaryEmail,
    name: {
      formatted: name?.formatted ?? user.displayName,
      ...(name?.givenName ? { givenName: name.givenName } : {}),
      ...(name?.familyName ? { familyName: name.familyName } : {}),
    },
    displayName: user.displayName,
    ...(user.externalId ? { externalId: user.externalId } : {}),
    active: user.active && !deleted,
  };
}

/**
 * The profile and new-user flag for a reconcile state over `sources` (a Better Auth user's
 * participating SCIM Users, already narrowed to a provisioning domain for a projection). See
 * {@link SCIMReconciledProfile} for the order the profile's SCIM User is chosen in.
 */
export function selectReconciledProfile(
  graph: IdentityGraph,
  userId: string,
  sources: readonly SCIMUser[],
  provisioningDomainId?: string,
): SCIMReconciledProfile {
  const written = graph
    .writtenSources(userId)
    .find(
      ({ user }) => provisioningDomainId === undefined || user.provisioningDomainId === provisioningDomainId,
    );
  const profileSourceId = graph.subjects.get(userId)?.profileSourceId;
  const chosen =
    written ??
    [
      sources.find((source) => source.id === profileSourceId),
      sources.find((source) => source.active),
      sources[0],
    ]
      .filter((source) => source !== undefined)
      .map((user) => ({ user, deleted: false }))[0];
  return {
    ...(chosen ? { profile: createSCIMUserProfile(chosen.user, chosen.deleted) } : {}),
    isNewUser: graph.isNewUser(userId),
  };
}
