// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import { captureExchange, createRedactor } from '../src/capture.ts';

const ORIGIN = 'https://random-words.trycloudflare.com';

async function exchange(path: string, body: unknown, responseBody: unknown) {
  return await captureExchange(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret-token', 'content-type': 'application/scim+json' },
      body: JSON.stringify(body),
    }),
    JSON.stringify(body),
    Response.json(responseBody, { status: 201 }),
  );
}

describe('capture mode', () => {
  it('records the request and response without the Authorization header', async () => {
    const captured = await exchange('/api/auth/scim/v2/Users', { userName: 'a@b.example' }, { id: '1' });
    expect(captured.request).toMatchObject({
      method: 'POST',
      path: '/api/auth/scim/v2/Users',
      headers: { 'content-type': 'application/scim+json' },
      body: { userName: 'a@b.example' },
    });
    expect(captured.request.headers).not.toHaveProperty('authorization');
    expect(captured.response).toMatchObject({ status: 201, body: { id: '1' } });
  });

  it('redacts emails, names, external ids, phones, tokens and the origin consistently', async () => {
    const user = {
      userName: 'jdoe',
      externalId: '6f1c2e9a-entra-object-id',
      name: { givenName: 'Jane', familyName: 'Doe', formatted: 'Jane Doe' },
      displayName: 'Jane Doe',
      emails: [{ value: 'Jane.Doe@contoso.example', primary: true }],
      phoneNumbers: [{ value: '+1 555 0100', type: 'work' }],
    };
    const created = await exchange('/api/auth/scim/v2/Users', user, {
      ...user,
      id: 'scim-id-1',
      meta: { location: `${ORIGIN}/api/auth/scim/v2/Users/scim-id-1` },
      token: 'abc',
    });
    const filtered = await captureExchange(
      new Request(`${ORIGIN}/api/auth/scim/v2/Users?filter=userName+eq+%22jdoe%22`),
      '',
      Response.json({ Resources: [] }),
    );
    const byEmail = await captureExchange(
      new Request(`${ORIGIN}/api/auth/scim/v2/Users?filter=emails.value+eq+%22jane.doe%40contoso.example%22`),
      '',
      Response.json({ Resources: [] }),
    );
    const [first, second, third] = createRedactor(ORIGIN)([created, filtered, byEmail]);
    expect(third?.request.query).toBe('?filter=emails.value eq "user1@example.com"');
    const text = JSON.stringify([first, second, third]);
    for (const secret of [
      'jdoe',
      'Jane',
      'Doe',
      'contoso',
      '6f1c2e9a',
      '555 0100',
      'trycloudflare',
      '"abc"',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(first?.request.body).toMatchObject({
      userName: 'user-1',
      emails: [{ value: 'user1@example.com', primary: true }],
      name: { givenName: 'given-1', familyName: 'family-1', formatted: 'name-1' },
      displayName: 'name-1',
    });
    expect(first?.response.body).toMatchObject({
      id: 'scim-id-1',
      userName: 'user-1',
      meta: { location: 'https://scim.example.com/api/auth/scim/v2/Users/scim-id-1' },
      token: '<redacted>',
    });
    expect(second?.request.query).toBe('?filter=userName eq "user-1"');
  });
});
