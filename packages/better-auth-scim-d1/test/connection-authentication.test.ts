// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-connections.test.ts and scim-dynamic-authentication.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import type { SCIMAuthenticationOptions, SCIMBearerTokenVerification } from '../src/configuration.ts';
import { scimD1 } from '../src/scim-d1.ts';
import { ALL_SCOPES, createTestAuth, rows, scimHeaders } from './support/auth.ts';
import { testDatabase } from './support/database.ts';

const probe =
  (request: (path: string, init?: RequestInit) => Promise<Response>) =>
  async (token: string | null, init: { method?: string; path?: string } = {}) =>
    await request(init.path ?? '/scim/v2/Probe', {
      method: init.method ?? 'GET',
      headers: token === null ? { accept: 'application/scim+json' } : scimHeaders(token),
      ...(init.method === 'POST' ? { body: '{}' } : {}),
    });

const staticConnection = {
  id: 'workforce',
  provisioningDomainId: 'workspace-acme',
  credentials: [
    { type: 'bearer', id: 'current', token: 'current-token' },
    { type: 'bearer', id: 'retiring', token: 'retiring-token', expiresAt: new Date(Date.now() + 60_000) },
    { type: 'bearer', id: 'expired', token: 'expired-token', expiresAt: new Date(Date.now() - 1) },
    { type: 'bearer', id: 'reader', token: 'reader-token', scopes: ['scim.users.read'] },
  ],
} as const;

describe('SCIM connection authentication', () => {
  it('accepts overlapping static credentials and rejects an expired one', async () => {
    const instance = await createTestAuth({ connections: [staticConnection] }, { probe: true });
    const send = probe(instance.request);
    const current = await send('current-token');
    expect(current.status).toBe(200);
    expect(await current.json()).toEqual({
      connection: { id: 'workforce', provisioningDomainId: 'workspace-acme' },
      principal: {
        type: 'static-bearer',
        connectionId: 'workforce',
        provisioningDomainId: 'workspace-acme',
        credentialId: 'current',
        scopes: ALL_SCOPES,
      },
    });
    expect((await send('retiring-token')).status).toBe(200);
    const expired = await send('expired-token');
    expect(expired.status).toBe(401);
    expect(expired.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');
    expect((await send('unknown-token')).status).toBe(401);
    expect((await send(null)).status).toBe(401);
  });

  it('enforces the scope the path and method need', async () => {
    const instance = await createTestAuth({ connections: [staticConnection] }, { probe: true });
    const send = probe(instance.request);
    expect((await send('reader-token')).status).toBe(200);
    const write = await send('reader-token', { method: 'POST' });
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({
      detail: 'The SCIM bearer token is missing the scim.users.write scope',
    });
    expect((await send('reader-token', { path: '/scim/v2/Groups/Probe' })).status).toBe(403);
  });

  it('authenticates verified bearer principals, declared or resolved by the application', async () => {
    const verified = new Map<string, SCIMBearerTokenVerification>([
      ['declared-token', { connectionId: 'workforce', credentialId: 'oauth-declared', scopes: ALL_SCOPES }],
      [
        'resolved-token',
        {
          connection: { id: 'tenant-7', provisioningDomainId: 'workspace-7' },
          credentialId: 'oauth-resolved',
          scopes: ['scim.users.read'],
        },
      ],
      [
        'expired-token-2',
        {
          connectionId: 'workforce',
          credentialId: 'old',
          scopes: ALL_SCOPES,
          expiresAt: new Date(Date.now() - 1),
        },
      ],
      [
        'colliding-token',
        {
          connection: { id: 'workforce', provisioningDomainId: 'elsewhere' },
          credentialId: 'x',
          scopes: ALL_SCOPES,
        },
      ],
    ]);
    const seen: unknown[] = [];
    const authentication: SCIMAuthenticationOptions = {
      verifyBearerToken(input, context) {
        seen.push(context.database === testDatabase());
        return verified.get(input.token) ?? null;
      },
    };
    const instance = await createTestAuth(
      { connections: [staticConnection], authentication },
      { probe: true },
    );
    const send = probe(instance.request);
    const declared = await send('declared-token');
    expect(await declared.json()).toMatchObject({
      connection: { id: 'workforce', provisioningDomainId: 'workspace-acme' },
      principal: { type: 'oauth-bearer', credentialId: 'oauth-declared' },
    });
    const resolved = await send('resolved-token');
    expect(await resolved.json()).toMatchObject({
      connection: { id: 'tenant-7', provisioningDomainId: 'workspace-7' },
      principal: { type: 'oauth-bearer', scopes: ['scim.users.read'] },
    });
    expect((await send('resolved-token', { method: 'POST' })).status).toBe(403);
    expect((await send('expired-token-2')).status).toBe(401);
    expect((await send('colliding-token')).status).toBe(401);
    expect(seen.every(Boolean)).toBe(true);
  });

  it('preserves verifier infrastructure failures as server errors', async () => {
    const instance = await createTestAuth(
      {
        authentication: {
          verifyBearerToken() {
            throw new Error('dynamic credential store unavailable');
          },
        },
      },
      { probe: true },
    );
    const response = await probe(instance.request)('infrastructure-error-token');
    expect(response.status).toBe(500);
    expect(response.headers.get('www-authenticate')).toBeNull();
    expect(await rows('scim_connection')).toEqual([]);
  });

  it('rejects a connection bound to another provisioning domain, or decommissioned', async () => {
    const instance = await createTestAuth({ connections: [staticConnection] }, { probe: true });
    const database = testDatabase();
    await database
      .prepare(
        "INSERT INTO scim_connection (id, provisioning_domain_id, status, created_at) VALUES ('workforce', 'workspace-old', 'active', ?)",
      )
      .bind(new Date().toISOString())
      .run();
    const moved = await probe(instance.request)('current-token');
    expect(moved.status).toBe(409);
    expect(await moved.json()).toMatchObject({
      detail: 'The connection provisioningDomainId changed after the connection was first used',
    });
    await database
      .prepare("UPDATE scim_connection SET provisioning_domain_id = 'workspace-acme', status = 'complete'")
      .run();
    expect((await probe(instance.request)('current-token')).status).toBe(401);
  });
});

describe('SCIM option validation', () => {
  it('rejects ambiguous connection identifiers and bearer credentials', () => {
    expect(() =>
      scimD1({
        database: testDatabase(),
        connections: [
          { id: ' workforce ', credentials: [{ type: 'bearer', id: 'valid', token: 'valid-token' }] },
        ],
      }),
    ).toThrow('SCIM connection ids must be trimmed');
    expect(() =>
      scimD1({
        database: testDatabase(),
        connections: [
          { id: 'workforce', credentials: [{ type: 'bearer', id: 'invalid', token: 'invalid token' }] },
        ],
      }),
    ).toThrow('SCIM bearer tokens cannot be empty or contain whitespace');
  });

  it('requires a connection, a verifier, or the managed catalog', () => {
    expect(() => scimD1({ database: testDatabase() })).toThrow(
      'The scim plugin requires a provisioning connection, bearer token verifier, or managed connection catalog.',
    );
    expect(() =>
      scimD1({ database: testDatabase(), authentication: { verifyBearerToken: () => null } }),
    ).not.toThrow();
  });

  it('rejects malformed authentication options and a missing database', () => {
    const missingVerifier: SCIMAuthenticationOptions = JSON.parse('{}');
    expect(() => scimD1({ database: testDatabase(), authentication: missingVerifier })).toThrow(
      'SCIM authentication requires a callable verifyBearerToken.',
    );
    const notADatabase: D1Database = JSON.parse('{}');
    expect(() =>
      scimD1({ database: notADatabase, authentication: { verifyBearerToken: () => null } }),
    ).toThrow('requires a D1Database binding');
  });
});
