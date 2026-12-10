// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/resource-key.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { createSCIMOrderKey, createSCIMUserExternalIdKey, createScopedKey } from '../src/resource-key.ts';

describe('SCIM persisted keys', () => {
  it('remain fixed-size for provider-controlled identifiers', () => {
    expect(createSCIMUserExternalIdKey('connection-a', 'external-id'.repeat(1_000))).toHaveLength(43);
  });

  it('scope User externalIds by exact connection and value', () => {
    expect(createSCIMUserExternalIdKey('connection-a', 'external-id')).toBe(
      createSCIMUserExternalIdKey('connection-a', 'external-id'),
    );
    expect(createSCIMUserExternalIdKey('connection-a', 'external-id')).not.toBe(
      createSCIMUserExternalIdKey('connection-b', 'external-id'),
    );
    expect(createSCIMUserExternalIdKey('connection-a', 'external-id')).not.toBe(
      createSCIMUserExternalIdKey('connection-a', 'EXTERNAL-ID'),
    );
  });

  it('preserve tuple boundaries and connection scope', () => {
    expect(createScopedKey(['ab', 'c'])).not.toBe(createScopedKey(['a', 'bc']));
    expect(createScopedKey(['connection-a', 'resource'])).not.toBe(
      createScopedKey(['connection-b', 'resource']),
    );
  });

  it('orders classic pagination keys by creation time, uniquely', () => {
    const earlier = createSCIMOrderKey(new Date('2026-01-01T00:00:00.000Z'));
    const later = createSCIMOrderKey(new Date('2026-01-01T00:00:00.001Z'));
    expect(earlier < later).toBe(true);
    const now = new Date();
    expect(createSCIMOrderKey(now)).not.toBe(createSCIMOrderKey(now));
  });
});
