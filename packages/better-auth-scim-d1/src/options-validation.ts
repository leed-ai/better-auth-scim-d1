// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/index.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { BetterAuthError } from '@better-auth/core/error';

import type { SCIMOptions } from './configuration.ts';
import {
  areValidSCIMScopes,
  isValidSCIMConnectionIdentifier,
  isValidSCIMCredentialId,
} from './connection-authentication.ts';
import { credentialHashOptionsError } from './credential-hash-keys.ts';
import { SCIM_MANAGED_CONNECTION_ID_PREFIX } from './managed-credentials.ts';
import { resolveSCIMD1TableNames } from './tables.ts';

/** Rejects plugin options that could never authenticate a request or that conflict with each other. */
export function validateSCIMOptions(options: SCIMOptions): void {
  const database: unknown = options.database;
  if (
    typeof database !== 'object' ||
    database === null ||
    !('prepare' in database) ||
    !('batch' in database)
  ) {
    throw new BetterAuthError('The scim plugin requires a D1Database binding as database.');
  }
  resolveSCIMD1TableNames(options.tables);
  const columns: unknown = options.betterAuthColumns;
  if (
    columns !== undefined &&
    columns !== 'as-configured' &&
    columns !== 'snake_case' &&
    typeof columns !== 'function'
  ) {
    throw new BetterAuthError("SCIM betterAuthColumns must be 'as-configured', 'snake_case' or a function.");
  }
  const maxInline = options.maxInlineProjectionUsers;
  if (maxInline !== undefined && (!Number.isInteger(maxInline) || maxInline < 1 || maxInline > 1000)) {
    throw new BetterAuthError('SCIM maxInlineProjectionUsers must be an integer between 1 and 1000.');
  }
  if (options.scheduleProjection !== undefined && typeof options.scheduleProjection !== 'function') {
    throw new BetterAuthError('SCIM scheduleProjection must be a function.');
  }
  if (options.authorizeConnection !== undefined && typeof options.authorizeConnection !== 'function') {
    throw new BetterAuthError('SCIM authorizeConnection must be a function.');
  }
  const revokeSessions: unknown = options.identity?.revokeSessions;
  if (revokeSessions !== undefined && typeof revokeSessions !== 'boolean') {
    throw new BetterAuthError('SCIM identity.revokeSessions must be a boolean.');
  }
  const connections = options.connections ?? [];
  const authenticationProvided = options.authentication !== undefined;
  const managedConnectionsProvided = options.managedConnections !== undefined;
  const hasBearerTokenVerifier = typeof options.authentication?.verifyBearerToken === 'function';
  if (authenticationProvided && !hasBearerTokenVerifier) {
    throw new BetterAuthError('SCIM authentication requires a callable verifyBearerToken.');
  }
  const { managedConnections } = options;
  if (managedConnections !== undefined) {
    const hashOptionsError = credentialHashOptionsError(managedConnections);
    if (hashOptionsError !== undefined) throw new BetterAuthError(hashOptionsError);
    const maxActiveCredentials = managedConnections.maxActiveCredentials ?? 5;
    if (!Number.isInteger(maxActiveCredentials) || maxActiveCredentials < 1 || maxActiveCredentials > 100) {
      throw new BetterAuthError('SCIM managed maxActiveCredentials must be an integer between 1 and 100.');
    }
    const lastUsedWriteIntervalSeconds = managedConnections.lastUsedWriteIntervalSeconds ?? 300;
    if (!Number.isInteger(lastUsedWriteIntervalSeconds) || lastUsedWriteIntervalSeconds < 0) {
      throw new BetterAuthError('SCIM managed lastUsedWriteIntervalSeconds must be a non-negative integer.');
    }
  }
  if (connections.length === 0 && !hasBearerTokenVerifier && !managedConnectionsProvided) {
    throw new BetterAuthError(
      'The scim plugin requires a provisioning connection, bearer token verifier, or managed connection catalog.',
    );
  }

  const connectionIds = new Set<string>();
  const bearerTokens = new Set<string>();
  for (const connection of connections) {
    if (!isValidSCIMConnectionIdentifier(connection.id)) {
      throw new BetterAuthError(
        'SCIM connection ids must be trimmed and contain between 1 and 255 characters.',
      );
    }
    if (connection.id.startsWith(SCIM_MANAGED_CONNECTION_ID_PREFIX)) {
      throw new BetterAuthError(
        `Static SCIM connection ids cannot use the reserved "${SCIM_MANAGED_CONNECTION_ID_PREFIX}" prefix.`,
      );
    }
    if (connection.credentials.length === 0 && !hasBearerTokenVerifier) {
      throw new BetterAuthError('SCIM connections require a static credential or bearer token verifier.');
    }
    if (
      connection.provisioningDomainId !== undefined &&
      !isValidSCIMConnectionIdentifier(connection.provisioningDomainId)
    ) {
      throw new BetterAuthError(
        'SCIM provisioning domain ids must be trimmed and contain between 1 and 255 characters.',
      );
    }
    if (connectionIds.has(connection.id)) {
      throw new BetterAuthError('SCIM connection ids must be unique.');
    }
    connectionIds.add(connection.id);

    const credentialIds = new Set<string>();
    for (const credential of connection.credentials) {
      if (!isValidSCIMCredentialId(credential.id)) {
        throw new BetterAuthError(
          'SCIM credential ids must be trimmed and contain between 1 and 255 characters.',
        );
      }
      if (credentialIds.has(credential.id)) {
        throw new BetterAuthError('SCIM credential ids must be unique within a connection.');
      }
      credentialIds.add(credential.id);
      if (!credential.token || /\s/.test(credential.token)) {
        throw new BetterAuthError('SCIM bearer tokens cannot be empty or contain whitespace.');
      }
      if (credential.scopes && !areValidSCIMScopes(credential.scopes)) {
        throw new BetterAuthError('SCIM credential scopes must be non-empty, unique, and supported.');
      }
      if (
        credential.expiresAt !== undefined &&
        (!(credential.expiresAt instanceof Date) || Number.isNaN(credential.expiresAt.getTime()))
      ) {
        throw new BetterAuthError('SCIM credential expiry must be a valid Date.');
      }
      if (bearerTokens.has(credential.token)) {
        throw new BetterAuthError('SCIM bearer tokens must be unique.');
      }
      bearerTokens.add(credential.token);
    }
  }
}
