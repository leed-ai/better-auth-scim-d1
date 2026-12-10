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

/** A SCIM error a hook answers instead of letting the request proceed. */
export interface SCIMHookRejection {
  action: 'reject';
  /** The HTTP status. Defaults to `403`. */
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
}

/**
 * Read-only database access for hooks. Run reads with a prepared statement's `first`, `all` or
 * `raw`. A hook never runs a write itself: reconcile hooks return their writes as prepared
 * statements, which join the request's batch.
 */
export interface SCIMReadContext {
  readonly database: Pick<D1Database, 'prepare'>;
}

/** Read context for resolving an incoming SCIM User before its batch. */
export type SCIMIdentityResolutionContext = SCIMReadContext;

/** Context for reconcile hooks: reads, and the instant the request writes at. */
export interface SCIMReconcileContext extends SCIMReadContext {
  /** The request's timestamp; use it for rows the hook writes so they match the SCIM change. */
  readonly now: Date;
}

/**
 * Statements a reconcile hook contributes. They run in the request's batch, after the SCIM change's
 * own writes, and commit or roll back with it.
 */
export type SCIMHookStatements = readonly D1PreparedStatement[] | void | undefined;

/** Complete global lifecycle state for one linked Better Auth user. */
export interface SCIMIdentityState {
  readonly userId: string;
  readonly active: boolean;
  readonly profileSourceId?: string;
  readonly sources: readonly SCIMIdentitySource[];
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
export interface SCIMProjectedUserState {
  provisioningDomainId: string;
  userId: string;
  active: boolean;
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
