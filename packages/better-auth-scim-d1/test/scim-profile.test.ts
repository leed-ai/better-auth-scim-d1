// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-profile.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createTestAuth } from './support/auth.ts';
import { testDatabase } from './support/database.ts';
import { persisted } from './support/persisted.ts';

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';

describe('SCIM canonical User profiles', () => {
  it('round-trips provider-standard names, displayName, and typed emails', async () => {
    const { api } = await createTestAuth({
      connections: [
        {
          id: 'workforce',
          credentials: [{ type: 'bearer', id: 'test-scim-token', token: 'test-scim-token' }],
        },
      ],
    });
    const headers = { authorization: 'Bearer test-scim-token' };
    const created = await api.createSCIMUser({
      body: {
        schemas: [USER_SCHEMA],
        userName: 'Ada.Login@Example.com',
        displayName: 'Countess of Lovelace',
        name: {
          formatted: 'Augusta Ada King, Countess of Lovelace',
          givenName: 'Augusta Ada',
          familyName: 'King',
        },
        emails: [
          { value: 'ada.shared@example.com', type: 'home', primary: true },
          { value: 'ada.shared@example.com', type: 'work' },
          { value: 'ada.alias@example.com', type: 'other' },
        ],
      },
      headers,
    });
    const retrieved = await api.getSCIMUser({ params: { userId: created.id }, headers });

    expect(retrieved).toMatchObject({
      schemas: [USER_SCHEMA],
      id: created.id,
      userName: 'Ada.Login@Example.com',
      displayName: 'Countess of Lovelace',
      name: {
        formatted: 'Augusta Ada King, Countess of Lovelace',
        givenName: 'Augusta Ada',
        familyName: 'King',
      },
      emails: [
        { value: 'ada.shared@example.com', type: 'home', primary: true },
        { value: 'ada.shared@example.com', type: 'work', primary: false },
        { value: 'ada.alias@example.com', type: 'other', primary: false },
      ],
    });
    const [stored] = await persisted.scimUsers();
    const attributes: unknown = JSON.parse(stored?.serializedAttributes ?? '{}');
    expect(attributes).toMatchObject({ emails: retrieved.emails });
    expect((await persisted.users())[0]).toMatchObject({
      email: 'ada.shared@example.com',
      name: 'Countess of Lovelace',
    });

    await testDatabase()
      .prepare("UPDATE scim_user SET attributes = 'corrupt' WHERE id = ?")
      .bind(created.id)
      .run();
    await expect(api.getSCIMUser({ params: { userId: created.id }, headers })).rejects.toThrowError(
      expect.objectContaining({
        statusCode: 500,
        body: expect.objectContaining({ detail: 'Stored SCIM User attribute state is invalid' }),
      }),
    );
  });
});
