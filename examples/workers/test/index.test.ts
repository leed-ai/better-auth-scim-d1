// SPDX-License-Identifier: MIT
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vite-plus/test';

import shippedMigration from '../../../packages/better-auth-scim-d1/migrations/0001_scim_d1.sql?raw';
import shippedPendingMigration from '../../../packages/better-auth-scim-d1/migrations/0002_scim_d1_projection_pending.sql?raw';
import betterAuthMigration from '../migrations/0001_better_auth.sql?raw';
import scimMigration from '../migrations/0002_scim_d1.sql?raw';
import appMigration from '../migrations/0003_example_app.sql?raw';
import pendingMigration from '../migrations/0004_scim_d1_projection_pending.sql?raw';
import worker, { type Env } from '../src/index.ts';

function isExampleEnv(value: unknown): value is Env {
  return typeof value === 'object' && value !== null && 'DB' in value && 'ADMIN_TOKEN' in value;
}

function exampleEnv(): Env {
  if (!isExampleEnv(env))
    throw new Error('wrangler.jsonc and vite.config.ts must provide the example bindings');
  return env;
}

const call = async (path: string, init: RequestInit = {}): Promise<Response> =>
  await worker.fetch(
    new Request(`https://scim.example.com${path}`, init),
    exampleEnv(),
    createExecutionContext(),
  );

const admin = async (path: string, body: Record<string, unknown>) =>
  await call(path, {
    method: 'POST',
    headers: { authorization: 'Bearer example-test-admin-token', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const scim = async (token: string, method: string, path: string, body?: unknown) =>
  await call(`/api/auth/scim/v2${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const statements = (sql: string) =>
  sql
    .split('\n')
    .filter((line) => line.trim() && !line.startsWith('--'))
    .map((line) => exampleEnv().DB.prepare(line));

const membership = async () =>
  await exampleEnv().DB.prepare('SELECT role, active FROM app_membership').first();

beforeAll(async () => {
  await exampleEnv().DB.batch([
    ...statements(betterAuthMigration),
    ...statements(scimMigration),
    ...statements(appMigration),
    ...statements(pendingMigration),
  ]);
});

describe('example Worker', () => {
  it('ships the plugin migrations unchanged and answers health checks', async () => {
    expect(scimMigration).toBe(shippedMigration);
    expect(pendingMigration).toBe(shippedPendingMigration);
    expect(await (await call('/health')).json()).toEqual({ database: true });
  });

  it('provisions through a managed connection, projects roles and rotates its token', async () => {
    expect((await admin('/admin/scim/connections', {})).status).toBe(201);
    const unauthorized = await call('/admin/scim/connections', { method: 'POST', body: '{}' });
    expect(unauthorized.status).toBe(401);
    const created = await (
      await admin('/admin/scim/connections', { provisioningDomainId: 'acme' })
    ).json<{
      token: string;
      connection: { connectionId: string };
      credential: { credentialId: string };
    }>();
    const user = await scim(created.token, 'POST', '/Users', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'ada@example.com',
    });
    expect(user.status).toBe(201);
    const { id } = await user.json<{ id: string }>();
    const group = await scim(created.token, 'POST', '/Groups', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
      displayName: 'Admins',
      members: [{ value: id }],
    });
    expect(group.status).toBe(201);
    expect(await membership()).toEqual({ role: 'admin', active: 1 });

    const rotated = await (
      await admin('/admin/scim/rotate', {
        provisioningDomainId: 'acme',
        connectionId: created.connection.connectionId,
      })
    ).json<{ token: string }>();
    expect((await scim(created.token, 'GET', '/Users')).status).toBe(200);
    expect((await scim(rotated.token, 'GET', '/Users')).status).toBe(200);
    await admin('/admin/scim/revoke', {
      provisioningDomainId: 'acme',
      connectionId: created.connection.connectionId,
      credentialId: created.credential.credentialId,
    });
    expect((await scim(created.token, 'GET', '/Users')).status).toBe(401);

    const deactivated = await scim(rotated.token, 'PATCH', `/Users/${id}`, {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [{ op: 'Replace', path: 'active', value: 'False' }],
    });
    expect(deactivated.status).toBe(200);
    expect(await membership()).toEqual({ role: 'member', active: 0 });
    const config = await scim(rotated.token, 'GET', '/ServiceProviderConfig');
    expect(await config.json()).toMatchObject({ patch: { supported: true }, bulk: { supported: false } });
  });
});
