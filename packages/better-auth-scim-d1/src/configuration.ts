// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/configuration.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMHookRejection, SCIMIdentity, SCIMProjection } from './hook-types.ts';
import type { SCIMD1TableNames } from './tables.ts';

/** An operation scope carried by an authenticated SCIM principal. */
export type SCIMScope = 'scim.users.read' | 'scim.users.write' | 'scim.groups.read' | 'scim.groups.write';

/** One static bearer credential accepted by a SCIM connection. */
export interface SCIMBearerCredentialOptions {
  type: 'bearer';
  /** Stable identifier included in the authenticated SCIM principal. */
  id: string;
  /** Opaque secret presented in the HTTP Authorization header. */
  token: string;
  /** Operation scopes granted to this credential. Defaults to every scope. */
  scopes?: readonly SCIMScope[];
  /** Optional hard expiry used for staged credential rotation. */
  expiresAt?: Date;
}

/** A code-defined SCIM provisioning connection. */
export interface SCIMConnectionOptions {
  /** Immutable identifier used to scope every provisioned resource. */
  id: string;
  /** Active and retiring credentials accepted for this connection. */
  credentials: readonly SCIMBearerCredentialOptions[];
  /**
   * Application-owned boundary that receives provisioned resources.
   * Defaults to the connection id.
   */
  provisioningDomainId?: string;
}

/** The connection resolved from an authenticated SCIM request. */
export interface SCIMConnection {
  id: string;
  provisioningDomainId: string;
}

interface SCIMPrincipalFields {
  connectionId: string;
  provisioningDomainId: string;
  credentialId: string;
  scopes: readonly SCIMScope[];
  expiresAt?: Date;
}

/** A principal authenticated from a code-defined static bearer credential. */
export interface SCIMStaticBearerPrincipal extends SCIMPrincipalFields {
  type: 'static-bearer';
}

/** A principal authenticated by an application-owned OAuth verifier. */
export interface SCIMOAuthBearerPrincipal extends SCIMPrincipalFields {
  type: 'oauth-bearer';
}

/** A principal authenticated by the framework-managed connection catalog. */
export interface SCIMManagedBearerPrincipal extends SCIMPrincipalFields {
  type: 'managed-bearer';
}

/** The authenticated identity attached to a SCIM request. */
export type SCIMPrincipal = SCIMStaticBearerPrincipal | SCIMManagedBearerPrincipal | SCIMOAuthBearerPrincipal;

/** Bearer request data passed to an application-owned token verifier. */
export interface SCIMBearerTokenVerificationInput {
  token: string;
  method: string;
  path: string;
  headers: Headers;
}

/** Verified bearer claims resolved before a SCIM request is authorized. */
export interface SCIMDeclaredConnectionVerificationResult {
  /** Identifier of a connection declared in `SCIMOptions.connections`. */
  connectionId: string;
  /** A configured-connection result cannot also resolve a connection. */
  connection?: never;
  credentialId: string;
  scopes: readonly SCIMScope[];
  expiresAt?: Date;
}

/**
 * Verified bearer claims and their application-resolved provisioning
 * connection.
 */
export interface SCIMResolvedConnectionVerificationResult {
  /**
   * Application-owned connection resolved in the same operation that verifies
   * the bearer credential.
   */
  connection: SCIMConnection;
  /** A resolved-connection result cannot also reference a configured ID. */
  connectionId?: never;
  credentialId: string;
  scopes: readonly SCIMScope[];
  expiresAt?: Date;
}

/** A configured or application-resolved bearer token verification. */
export type SCIMBearerTokenVerification =
  | SCIMDeclaredConnectionVerificationResult
  | SCIMResolvedConnectionVerificationResult;

/** Database access available to an application-owned bearer token verifier. */
export interface SCIMBearerTokenVerificationContext {
  /** The plugin's D1 database. Verification runs before, and outside, the request's batch. */
  database: D1Database;
}

/** Application-owned verification boundary for bearer access tokens. */
export interface SCIMAuthenticationOptions {
  verifyBearerToken(
    input: SCIMBearerTokenVerificationInput,
    context: SCIMBearerTokenVerificationContext,
  ): SCIMBearerTokenVerification | null | Promise<SCIMBearerTokenVerification | null>;
}

/**
 * Versioned HMAC keys for managed credential digests. New digests use `currentVersion`; a stored
 * digest is verified with the key version it records, and moved to `currentVersion` the next time
 * its token is used. Properties other than `currentVersion` and `keys` are ignored.
 */
export interface SCIMCredentialHashKeyRing {
  /** The key version new digests are made with. Must be a version present in `keys`. */
  currentVersion: number;
  /**
   * Keys by version: each property name is a positive integer (`"1"`, `"2"`, ...) and each key
   * contains at least 32 characters. Remove a version only once no active credential uses it
   * (see `countSCIMManagedCredentialKeyVersions`); a token whose digest names a missing version
   * is refused.
   */
  keys: Readonly<Record<string, string>>;
}

/** The HMAC key managed credentials are digested with: one secret, or a key ring. */
export type SCIMCredentialHashOptions =
  | {
      /**
       * Independent HMAC secret used to digest managed bearer credentials, the same as a key ring
       * holding only this key at version 1. Must contain at least 32 characters.
       */
      credentialHashSecret: string;
      credentialHashKeys?: never;
    }
  | {
      /** Versioned HMAC keys used to digest managed bearer credentials. */
      credentialHashKeys: SCIMCredentialHashKeyRing;
      credentialHashSecret?: never;
    };

/** Configuration for the optional SCIM-owned connection catalog. */
export type SCIMManagedConnectionOptions = SCIMCredentialHashOptions & {
  /**
   * Maximum number of unexpired, non-revoked credentials per connection.
   * Must be an integer from `1` through `100`. Defaults to `5`.
   */
  maxActiveCredentials?: number;
  /**
   * Minimum interval between persisted last-used updates for a credential.
   * Must be a nonnegative integer. Defaults to `300` seconds.
   */
  lastUsedWriteIntervalSeconds?: number;
};

/** Durable lifecycle state for one persisted SCIM connection binding. */
export type SCIMConnectionDecommissionStatus = 'active' | 'reconciling' | 'complete';

/** Microsoft Entra provisioning client compatibility. */
export interface SCIMMicrosoftEntraCompatibilityOptions {
  /**
   * Accept Microsoft's classic, attribute-less Group schema marker on
   * `POST /Groups`. The marker is never advertised, persisted, or returned.
   * Defaults to `false`.
   */
  acceptLegacyGroupSchema?: boolean;
}

/** Narrow ingress compatibility for documented provider request shapes. */
export interface SCIMCompatibilityOptions {
  microsoftEntra?: SCIMMicrosoftEntraCompatibilityOptions;
}

/**
 * How the columns of Better Auth's `user` and `session` tables are named in D1, beyond what Better
 * Auth's own schema says. `'as-configured'` (the default) uses each field's configured name (its
 * `fieldName` mapping, else the field name). `'snake_case'` writes that name in snake_case
 * (`emailVerified` becomes `email_verified`), for tables whose columns a query-builder plugin renames
 * below Better Auth, such as Kysely's `CamelCasePlugin`. A function maps each column itself; it
 * receives the model, the field and the configured column name, `id` included.
 */
export type SCIMBetterAuthColumns =
  | 'as-configured'
  | 'snake_case'
  | ((input: {
      readonly model: 'user' | 'session';
      readonly field: string;
      readonly column: string;
    }) => string);

/** An authenticated SCIM request, as `authorizeConnection` sees it. */
export interface SCIMConnectionAuthorizationInput {
  /** The connection the bearer token resolved to. */
  readonly connection: SCIMConnection;
  /** The verified credential: its type, id and scopes. */
  readonly principal: SCIMPrincipal;
  readonly request: { readonly method: string; readonly path: string; readonly headers: Headers };
}

/** Nothing (`undefined` or `null`) or `{ action: 'allow' }` lets the request proceed; a rejection answers its SCIM error. */
export type SCIMConnectionAuthorization = void | null | { action: 'allow' } | SCIMHookRejection;

/** Configuration for the SCIM plugin. */
export interface SCIMOptions {
  /** The D1 database that holds the plugin's tables and Better Auth's users. */
  database: D1Database;
  /** Table names, when the plugin's tables were created with custom names (see `generateSCIMD1Migration`). */
  tables?: Partial<SCIMD1TableNames>;
  /** How Better Auth's columns are named in D1, when not as its schema configures them. Defaults to `'as-configured'`. */
  betterAuthColumns?: SCIMBetterAuthColumns;
  /**
   * Code-defined provisioning connections accepted by the SCIM endpoint.
   * May be omitted when an application verifier or the managed connection
   * catalog resolves connections.
   */
  connections?: readonly SCIMConnectionOptions[];
  /** Optional verification boundary for bearer access tokens. */
  authentication?: SCIMAuthenticationOptions;
  /** Optional SCIM-owned persisted connection and credential catalog. */
  managedConnections?: SCIMManagedConnectionOptions;
  /**
   * Decides whether a connection may use SCIM now, after its bearer token is verified, its scope
   * checked and its connection resolved, and before the request reads or writes anything (pending
   * projection work included). Refuse a tenant that is not entitled, has no verified domain, is
   * suspended, ... with a rejection, answered as a SCIM error (403 unless it gives another status).
   * A hook that throws answers a SCIM 500. Runs on every authenticated SCIM request.
   */
  authorizeConnection?(
    input: SCIMConnectionAuthorizationInput,
    context: SCIMBearerTokenVerificationContext,
  ): SCIMConnectionAuthorization | Promise<SCIMConnectionAuthorization>;
  /** Optional explicit linking and global lifecycle integration. */
  identity?: SCIMIdentity;
  /** Optional application or tenancy projection. No projection grants access. */
  projection?: SCIMProjection;
  /**
   * The most Better Auth users one request recomputes the projection of in its own batch. A Group
   * change that affects more commits its SCIM change and the projection of the first this many users
   * (in user id order), records the rest as pending projection work in the same batch, and answers
   * the identity provider at once. Pending work is processed one page of this many users per batch,
   * by `processPendingSCIMProjection` or by later SCIM requests for the provisioning domain. An
   * integer from 1 through 1000; defaults to 50.
   */
  maxInlineProjectionUsers?: number;
  /**
   * Called after a request commits when it left projection work pending for a provisioning domain,
   * so the application can drive `processPendingSCIMProjection` (from a queue, a workflow or a
   * scheduled job) until it reports nothing more. A failure is logged and never changes the SCIM
   * response; the pending work stays recorded. Without this option, each later SCIM request of the
   * provisioning domain processes one page before it runs.
   */
  scheduleProjection?(input: { provisioningDomainId: string }): void | Promise<void>;
  /** Narrow ingress compatibility for documented provider request shapes. */
  compatibility?: SCIMCompatibilityOptions;
}
