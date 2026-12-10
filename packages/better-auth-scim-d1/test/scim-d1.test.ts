// SPDX-License-Identifier: MIT
import type { BetterAuthPlugin } from 'better-auth';
import { describe, expect, it } from 'vite-plus/test';

import { SCIM_D1_PLUGIN_ID, scimD1 } from '../src/scim-d1.ts';
import { testDatabase } from './support/database.ts';

describe('scimD1', () => {
  it('is a Better Auth plugin registered under its id', () => {
    const plugin: BetterAuthPlugin = scimD1({
      database: testDatabase(),
      authentication: { verifyBearerToken: () => null },
    });
    expect(plugin.id).toBe(SCIM_D1_PLUGIN_ID);
  });

  it('keeps the D1 binding it was given', () => {
    const database = testDatabase();
    expect(scimD1({ database, authentication: { verifyBearerToken: () => null } }).options.database).toBe(
      database,
    );
  });

  it('rejects table names that are not plain identifiers', () => {
    expect(() =>
      scimD1({
        database: testDatabase(),
        tables: { user: 'scim user' },
        authentication: { verifyBearerToken: () => null },
      }),
    ).toThrow(/plain SQL identifier/);
  });
});
