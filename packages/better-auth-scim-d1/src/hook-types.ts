// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/configuration.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMErrorType } from './scim-error.ts';
import type { SCIMCanonicalUser } from './user-resource-types.ts';

/** One connection-owned identity source participating in aggregate lifecycle. */
export interface SCIMIdentitySource {
  readonly id: string;
  readonly connectionId: string;
  readonly provisioningDomainId: string;
  readonly active: boolean;
}

/**
 * A SCIM error a hook answers instead of letting the request proceed. A rejection with any other
 * `status`, an unknown `scimType` or no string `detail` is a programming error and answers a SCIM 500.
 */
export interface SCIMHookRejection {
  action: 'reject';
  /**
   * The HTTP status: 400, 403 or 409. Defaults to `403` for `identity.resolveUser` and
   * `authorizeConnection`, and to `400` for `identity.validateUser`.
   */
  status?: 400 | 403 | 409;
  /** The SCIM error `detail`, returned to the identity provider. */
  detail: string;
  /** The SCIM error `scimType`, when one applies. */
  scimType?: SCIMErrorType;
}

/** Explicit create, link or reject decision for an incoming SCIM User. */
export type SCIMIdentityResolution =
  | { action: 'create' }
  | {
      action: 'link';
      userId: string;
      profile: 'manage' | 'preserve';
    }
  | SCIMHookRejection;

/** Canonical incoming identity passed to application-owned resolution. */
export interface SCIMIdentityResolutionInput {
  connectionId: string;
  provisioningDomainId: string;
  resource: SCIMCanonicalUser;
  /**
   * Set when the User reuses the externalId of a SCIM User this connection deleted: the Better Auth
   * user it will be relinked to, and whether it managed that user's profile. The relink target is
   * fixed; return `reject` to refuse it, anything else relinks.
   */
  relink?: { readonly userId: string; readonly profile: 'manage' | 'preserve' };
}

/**
 * Read-only database access for hooks. Run reads with a prepared statement's `first`, `all` or
 * `raw`. A hook never runs a write itself: reconcile hooks return their writes as prepared
 * statements, which join the request's batch.
 */
export interface SCIMReadContext {
  readonly database: Pick<D1Database, 'prepare'>;
}

/**
 * Registers work that is not SQL (clearing a cache, sending a notification) to run once the
 * request's batch has committed. It never runs when the batch rolls back. Callbacks run in order;
 * one that fails is logged through Better Auth's logger and never changes the SCIM response.
 */
export type SCIMAfterCommit = (callback: () => Promise<void> | void) => void;

/** Read context for resolving an incoming SCIM User before its batch. */
export interface SCIMIdentityResolutionContext extends SCIMReadContext {
  /** Runs `callback` after the batch that creates or links this User commits. */
  readonly afterCommit: SCIMAfterCommit;
}

/** Context for reconcile hooks: reads, the instant the request writes at, and after-commit work. */
export interface SCIMReconcileContext extends SCIMReadContext {
  /** The request's timestamp; use it for rows the hook writes so they match the SCIM change. */
  readonly now: Date;
  /** Runs `callback` after the batch these statements join commits. */
  readonly afterCommit: SCIMAfterCommit;
  /**
   * Keeps the user's sessions in this request: the plugin's own session deletion (see
   * `identity.revokeSessions`) does not run for the user, for example because the hook refuses to
   * apply a deactivation. The SCIM change itself still commits.
   */
  readonly keepSessions: () => void;
}

/**
 * The profile of one SCIM User, as the request calling the hook leaves it: the values it wrote, not
 * a re-read of the Better Auth user, which a create has not committed yet.
 */
export interface SCIMUserProfile {
  /** The SCIM User resource id the profile comes from. */
  readonly scimUserId: string;
  readonly connectionId: string;
  readonly userName: string;
  /** The primary email, lowercased. */
  readonly email: string;
  readonly name: { readonly givenName?: string; readonly familyName?: string; readonly formatted: string };
  readonly displayName: string;
  readonly externalId?: string;
  /** Whether this SCIM User is active. A SCIM User this request deleted reports `false`. */
  readonly active: boolean;
}

/**
 * Statements a reconcile hook contributes. They run in the request's batch, after the SCIM change's
 * own writes, and commit or roll back with it.
 */
export type SCIMHookStatements = readonly D1PreparedStatement[] | void | undefined;

/**
 * The profile fields both reconcile states carry. `profile` comes from, in order of preference: the
 * SCIM User this request created, changed or deleted; the SCIM User that manages the Better Auth
 * user's profile; the first active SCIM User; the first SCIM User, each among the state's SCIM Users
 * (for a projection, those of its provisioning domain). It is absent when the state has no SCIM User
 * and the request deleted none.
 */
export interface SCIMReconciledProfile {
  readonly profile?: SCIMUserProfile;
  /** Whether this request created the Better Auth user. */
  readonly isNewUser: boolean;
}

/** Complete global lifecycle state for one linked Better Auth user. */
export interface SCIMIdentityState extends SCIMReconciledProfile {
  readonly userId: string;
  readonly active: boolean;
  /**
   * Whether this request moves the user from active to inactive: it is inactive now, and before the
   * request it had an active SCIM User or none at all. False for a user this request created.
   */
  readonly deactivated: boolean;
  readonly profileSourceId?: string;
  readonly sources: readonly SCIMIdentitySource[];
}

/** The User write `identity.validateUser` is asked about. */
export type SCIMUserValidationOperation = 'create' | 'replace' | 'patch' | 'reprovision';

/** A User write, as `identity.validateUser` sees it before anything is written. */
export interface SCIMUserValidationInput {
  /** `create` (POST), `replace` (PUT), `patch` (PATCH), or `reprovision` (POST reusing an inactive User's externalId). */
  readonly operation: SCIMUserValidationOperation;
  readonly connectionId: string;
  readonly provisioningDomainId: string;
  /** The SCIM User id; absent on create. */
  readonly scimUserId?: string;
  /** The Better Auth user the SCIM User is linked to; absent on a create that makes a new one. */
  readonly userId?: string;
  /** The User as the request would leave it. */
  readonly resource: SCIMCanonicalUser;
  /** The stored User before the request; absent on create. */
  readonly previous?: SCIMCanonicalUser;
}

/** Explicit identity linking and application lifecycle reconciliation. */
export interface SCIMIdentity {
  /**
   * Resolves a stable application-owned mapping, or rejects the User with a SCIM error. Returning
   * `link` must not be based on an unverified email match.
   */
  resolveUser?(
    input: SCIMIdentityResolutionInput,
    context: SCIMIdentityResolutionContext,
  ): SCIMIdentityResolution | Promise<SCIMIdentityResolution>;
  /**
   * Accepts or refuses the values of every User write that changes a SCIM User: create, PUT, PATCH
   * and reprovision. Runs before anything is written; a PATCH that changes nothing does not call it,
   * and a request decided again after a concurrent change calls it again. Return nothing (`undefined`
   * or `null`) to accept, or a rejection, answered as a SCIM error (status 400 unless the rejection
   * gives another). Unlike `authorizeConnection`, `{ action: 'allow' }` is not an answer here.
   */
  validateUser?(
    input: SCIMUserValidationInput,
    context: SCIMReadContext,
  ): void | null | SCIMHookRejection | Promise<void | null | SCIMHookRejection>;
  /**
   * Whether the plugin deletes every session of a user a request deactivates (`deactivated` in the
   * state), in the request's batch. Defaults to `true`. Set `false` to own revocation, for example
   * per provisioning domain, from `reconcileUser` or `projection.reconcileUser`.
   */
  revokeSessions?: boolean;
  /** Reconciles global enabled or disabled state; returns the statements that apply it. */
  reconcileUser?(
    input: SCIMIdentityState,
    context: SCIMReconcileContext,
  ): SCIMHookStatements | Promise<SCIMHookStatements>;
}

/** A SCIM Group used as an application authorization source. */
export interface SCIMGroupAuthorizationSource {
  type: 'group';
  /** Stable source identity; currently the SCIM Group resource id. */
  id: string;
  externalId?: string;
  displayName: string;
}

/** A canonical SCIM fact that may be mapped to application authorization. */
export type SCIMAuthorizationSource = SCIMGroupAuthorizationSource;

/** One validated, source-aware role grant passed to a projection. */
export interface SCIMProjectedRoleGrant {
  source: SCIMAuthorizationSource;
  role: string;
}

/** The complete desired projection state for one Better Auth user. */
export interface SCIMProjectedUserState extends SCIMReconciledProfile {
  provisioningDomainId: string;
  userId: string;
  active: boolean;
  /** Whether this request makes the user inactive in this provisioning domain (as for `SCIMIdentityState`). */
  deactivated: boolean;
  sources: readonly SCIMIdentitySource[];
  grants: readonly SCIMProjectedRoleGrant[];
}

/** Input passed to an application's SCIM role mapper. */
export interface SCIMRoleMappingInput {
  connectionId: string;
  provisioningDomainId: string;
  scimUserId: string;
  userId: string;
  source: SCIMAuthorizationSource;
}

/** Input passed to an application's SCIM role existence check. */
export interface SCIMRoleExistenceInput {
  connectionId: string;
  provisioningDomainId: string;
  role: string;
}

/** Maps canonical SCIM authorization sources to application roles. */
export interface SCIMRoleProjection {
  /** Maps one source fact to opaque application role slugs. */
  map(
    input: SCIMRoleMappingInput,
    context: SCIMReadContext,
  ): readonly string[] | undefined | Promise<readonly string[] | undefined>;
  /** Confirms that a mapped role exists in the target domain. */
  exists(input: SCIMRoleExistenceInput, context: SCIMReadContext): boolean | Promise<boolean>;
}

/** Maps canonical SCIM facts to an application's access model. */
export interface SCIMProjection {
  roles?: SCIMRoleProjection;
  /**
   * Reconciles the complete effective state for one provisioning domain and returns the statements
   * that apply it. Implementations must be idempotent: the statements may describe no change.
   */
  reconcileUser(
    input: SCIMProjectedUserState,
    context: SCIMReconcileContext,
  ): SCIMHookStatements | Promise<SCIMHookStatements>;
}
