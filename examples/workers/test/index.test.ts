// SPDX-License-Identifier: MIT
import { SCIM_D1_PLUGIN_ID } from '@leed-ai/better-auth-scim-d1';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vite-plus/test';

import worker, { type Env } from '../src/index.ts';

/** Whether the test Worker's environment (wrangler.jsonc) binds the D1 database. */
function isExampleEnv(value: unknown): value is Env {
  return typeof value === 'object' && value !== null && 'DB' in value;
}

const call = async (path: string, init?: RequestInit): Promise<Response> => {
  if (!isExampleEnv(env)) throw new Error('wrangler.jsonc must bind the D1 database as DB');
  return worker.fetch(new Request(`https://scim.example.com${path}`, init), env);
};

describe('example Worker', () => {
  it('reports the plugin and a working D1 binding', async () => {
    const response = await call('/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ plugin: SCIM_D1_PLUGIN_ID, database: true });
  });

  it('answers SCIM requests with a SCIM 501 error until the endpoints exist', async () => {
    const response = await call('/api/auth/scim/v2/Users');
    expect(response.status).toBe(501);
    expect(response.headers.get('content-type')).toBe('application/scim+json');
    expect(await response.json()).toMatchObject({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
      status: '501',
    });
  });
});
