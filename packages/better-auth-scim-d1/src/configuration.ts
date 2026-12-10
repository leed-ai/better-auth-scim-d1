// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/configuration.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { SCIMIdentity, SCIMProjection } from './hook-types.ts';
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

/** Configuration for the optional SCIM-owned connection catalog. */
export interface SCIMManagedConnectionOptions {
  /**
   * Independent HMAC secret used to digest managed bearer credentials.
   * Must contain at least 32 characters.
   */
  credentialHashSecret: string;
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
}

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

/** Configuration for the SCIM plugin. */
export interface SCIMOptions {
  /** The D1 database that holds the plugin's tables and Better Auth's users. */
  database: D1Database;
  /** Table names, when the plugin's tables were created with custom names (see `generateSCIMD1Migration`). */
  tables?: Partial<SCIMD1TableNames>;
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
  /** Optional explicit linking and global lifecycle integration. */
  identity?: SCIMIdentity;
  /** Optional application or tenancy projection. No projection grants access. */
  projection?: SCIMProjection;
  /** Narrow ingress compatibility for documented provider request shapes. */
  compatibility?: SCIMCompatibilityOptions;
}
