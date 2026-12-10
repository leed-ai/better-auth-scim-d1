// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-active-normalization.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { normalizeSCIMUserEntraCompatibilityRequestBody } from '../src/active-normalization.ts';
import { scimD1 } from '../src/scim-d1.ts';
import { testDatabase } from './support/database.ts';
import { at, SCIM_MEDIA_TYPE, SCIM_PATCH_SCHEMA, SCIM_USER_SCHEMA } from './support/scim-http.ts';

describe('SCIM User active ingress helper', () => {
  it.each([
    ['true', true],
    ['True', true],
    ['TRUE', true],
    ['tRuE', true],
    ['false', false],
    ['False', false],
    ['FALSE', false],
    ['fAlSe', false],
  ] as const)(
    'normalizes the exact case-insensitive string %s at POST and PUT boundaries',
    (value, expected) => {
      for (const method of ['POST', 'PUT'] as const) {
        const body = { schemas: [SCIM_USER_SCHEMA], userName: 'boundary@example.com', active: value };
        const normalized = normalizeSCIMUserEntraCompatibilityRequestBody(method, body);

        expect(normalized).not.toBe(body);
        expect(normalized).toEqual({ ...body, active: expected });
        expect(body.active).toBe(value);
      }
    },
  );

  it.each([
    true,
    false,
    ' true',
    'true ',
    ' false ',
    '',
    'yes',
    '1',
    '0',
    1,
    0,
    null,
    [],
    [true],
    {},
    { value: true },
  ] as const)('leaves the rejected near-miss unchanged at POST and PUT boundaries', (value) => {
    for (const method of ['POST', 'PUT'] as const) {
      const body = { schemas: [SCIM_USER_SCHEMA], userName: 'boundary@example.com', active: value };
      expect(normalizeSCIMUserEntraCompatibilityRequestBody(method, body)).toBe(body);
    }
  });

  it('copies only User active containers whose values change', () => {
    const untouchedOperation = { op: 'replace', path: 'displayName', value: 'False' };
    const body = {
      schemas: [SCIM_PATCH_SCHEMA],
      Operations: [{ op: 'replace', path: 'active', value: 'False' }, untouchedOperation],
    };
    const normalized = normalizeSCIMUserEntraCompatibilityRequestBody('PATCH', body);

    expect(normalized).not.toBe(body);
    expect(normalized).toEqual({
      ...body,
      Operations: [{ op: 'replace', path: 'active', value: false }, untouchedOperation],
    });
    expect(at(normalized, 'Operations', 1)).toBe(untouchedOperation);
    expect(body.Operations[0]?.value).toBe('False');
    expect(
      normalizeSCIMUserEntraCompatibilityRequestBody('PATCH', { ...body, Operations: [untouchedOperation] }),
    ).toEqual({ ...body, Operations: [untouchedOperation] });
  });

  it('rewrites only changed User bodies while preserving request transport', async () => {
    const plugin = scimD1({
      database: testDatabase(),
      connections: [
        {
          id: 'request-normalization',
          credentials: [
            { type: 'bearer', id: 'request-normalization-token', token: 'request-normalization-token' },
          ],
        },
      ],
    });
    const controller = new AbortController();
    const request = new Request('https://example.com/api/auth/scim/v2/Users', {
      method: 'POST',
      headers: {
        authorization: 'Bearer request-normalization-token',
        'content-length': '999',
        'content-type': SCIM_MEDIA_TYPE,
        'x-request-marker': 'preserved',
      },
      body: JSON.stringify({
        schemas: [SCIM_USER_SCHEMA],
        userName: 'rewritten@example.com',
        active: 'False',
      }),
      signal: controller.signal,
    });
    const result = await plugin.onRequest(request);
    if (!result || !('request' in result)) throw new Error('Expected a normalized SCIM User request');

    expect(result.request.method).toBe('POST');
    expect(result.request.headers.get('authorization')).toBe('Bearer request-normalization-token');
    expect(result.request.headers.get('x-request-marker')).toBe('preserved');
    expect(result.request.headers.has('content-length')).toBe(false);
    expect(await result.request.json()).toMatchObject({ active: false });
    expect(result.request.signal.aborted).toBe(false);
    controller.abort();
    expect(result.request.signal.aborted).toBe(true);

    const acrossRuntimeBoundary = new Request('https://example.com/api/auth/scim/v2/Users', {
      method: 'POST',
      headers: { authorization: 'Bearer request-normalization-token', 'content-type': SCIM_MEDIA_TYPE },
      body: JSON.stringify({
        schemas: [SCIM_USER_SCHEMA],
        userName: 'runtime-boundary@example.com',
        active: 'True',
      }),
    });
    const requestLike: Request = Object.assign(Object.create(null), {
      url: acrossRuntimeBoundary.url,
      method: acrossRuntimeBoundary.method,
      headers: acrossRuntimeBoundary.headers,
      signal: acrossRuntimeBoundary.signal,
      clone: () => acrossRuntimeBoundary.clone(),
    });
    const boundaryResult = await plugin.onRequest(requestLike);
    if (!boundaryResult || !('request' in boundaryResult)) {
      throw new Error('Expected a runtime-boundary request to be normalized');
    }
    expect(await boundaryResult.request.json()).toMatchObject({ active: true });

    const unchangedUser = new Request('https://example.com/api/auth/scim/v2/Users', {
      method: 'POST',
      headers: { 'content-type': SCIM_MEDIA_TYPE },
      body: JSON.stringify({ schemas: [SCIM_USER_SCHEMA], userName: 'native@example.com', active: false }),
    });
    expect(await plugin.onRequest(unchangedUser)).toBeUndefined();

    const group = new Request('https://example.com/api/auth/scim/v2/Groups', {
      method: 'POST',
      headers: { 'content-type': SCIM_MEDIA_TYPE },
      body: JSON.stringify({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
        displayName: 'False',
        active: 'False',
      }),
    });
    expect(await plugin.onRequest(group)).toBeUndefined();
  });
});
