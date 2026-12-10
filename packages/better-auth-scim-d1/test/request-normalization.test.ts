// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-http-e2e.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { scimD1 } from '../src/scim-d1.ts';
import { createTestAuth, scimHeaders } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { CONTRACT_USER_SCHEMA } from './support/contract-http.ts';

const CONNECTION = {
  id: 'streaming-runtime',
  credentials: [{ type: 'bearer', id: 'streaming-token', token: 'streaming-token' }],
} as const;

describe('SCIM HTTP end-to-end', () => {
  it('normalizes SCIM DELETE requests from runtimes with empty body streams', async () => {
    const plugin = scimD1({ database: testDatabase(), connections: [CONNECTION] });
    const request = new Request('https://example.com/api/auth/scim/v2/Users/user-1', {
      method: 'DELETE',
      headers: { authorization: 'Bearer streaming-token' },
      body: new Blob([]),
    });
    const result = await plugin.onRequest(request);
    if (!result || !('request' in result))
      throw new Error('Expected SCIM DELETE normalization to return a request');
    expect(result.request.body).toBe(null);
    expect(result.request.headers.get('authorization')).toBe('Bearer streaming-token');
  });

  it('deletes a User over HTTP when the DELETE carries an empty body stream', async () => {
    const instance = await createTestAuth({ connections: [CONNECTION] });
    const created = await instance.request('/scim/v2/Users', {
      method: 'POST',
      headers: scimHeaders('streaming-token'),
      body: JSON.stringify({ schemas: [CONTRACT_USER_SCHEMA], userName: 'stream@example.com' }),
    });
    const { id } = await created.json<{ id: string }>();
    const deleted = await instance.request(`/scim/v2/Users/${id}`, {
      method: 'DELETE',
      headers: { authorization: 'Bearer streaming-token' },
      body: new Blob([]),
    });
    expect(deleted.status).toBe(204);
  });
});
