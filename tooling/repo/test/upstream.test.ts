// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import { PEER_POLICY } from '../src/peer-policy.ts';
import { REPO_ROOT } from '../src/repo-root.ts';
import {
  isNewerRelease,
  recordedUpstreamVersion,
  UPSTREAM_PACKAGE,
  upstreamIssueBody,
  upstreamIssueTitle,
} from '../src/upstream.ts';

const read = (path: string): string => readFileSync(join(REPO_ROOT, path), 'utf8');

describe('recordedUpstreamVersion', () => {
  it('reads the Version row, however the table is padded', () => {
    expect(recordedUpstreamVersion('| Field | Value |\n| --- | --- |\n| Version | `1.7.30` |\n')).toBe(
      '1.7.30',
    );
    expect(recordedUpstreamVersion('|   Version   |   `2.0.1`    |')).toBe('2.0.1');
  });

  it('fails when the row is missing or is not a stable version', () => {
    expect(() => recordedUpstreamVersion('# Upstream\n')).toThrow(/Version/);
    expect(() => recordedUpstreamVersion('| Version | `1.8.0-beta.1` |')).toThrow(/Version/);
  });
});

describe('isNewerRelease', () => {
  it.each([
    ['1.7.31', '1.7.30', true],
    ['1.8.0', '1.7.30', true],
    ['2.0.0', '1.99.99', true],
    ['1.7.30', '1.7.30', false],
    ['1.7.29', '1.7.30', false],
    ['1.6.99', '1.7.0', false],
    ['1.8.0-beta.13', '1.7.30', false],
    ['not a version', '1.7.30', false],
  ])('%s against %s is %s', (candidate, recorded, expected) => {
    expect(isNewerRelease(candidate, recorded)).toBe(expected);
  });

  it('refuses a recorded version that is not x.y.z', () => {
    expect(() => isNewerRelease('1.7.31', 'latest')).toThrow(/not x\.y\.z/);
  });
});

describe('the upstream issue', () => {
  it('names both versions in a title that identifies the release', () => {
    expect(upstreamIssueTitle('1.7.31', '1.7.30')).toBe(
      'Upstream @better-auth/scim 1.7.31 is released (this fork is at 1.7.30)',
    );
  });

  it('links the source diff, the changelog and npm', () => {
    const body = upstreamIssueBody('1.7.31', '1.7.30');
    expect(body).toContain('https://github.com/better-auth/better-auth/compare/v1.7.30...v1.7.31');
    expect(body).toContain('/blob/v1.7.31/packages/scim/CHANGELOG.md');
    expect(body).toContain('https://www.npmjs.com/package/@better-auth/scim/v/1.7.31');
  });
});

describe('the recorded fork point', () => {
  const version = recordedUpstreamVersion(read('UPSTREAM.md'));

  it('is the same version in UPSTREAM.md, NOTICE and the published package NOTICE', () => {
    expect(read('NOTICE')).toContain(`${UPSTREAM_PACKAGE} ${version}`);
    expect(read('packages/better-auth-scim-d1/NOTICE')).toBe(read('NOTICE'));
  });

  it('is the floor of the better-auth peer range', () => {
    expect(PEER_POLICY['better-auth']).toBe(`^${version}`);
  });

  it('keeps the upstream copyright notice beside the MIT license', () => {
    expect(read('LICENSE')).toMatch(/^MIT License/);
    expect(read('NOTICE')).toContain('Copyright (c) 2024 - present, Bereket Engida');
    expect(read('packages/better-auth-scim-d1/LICENSE')).toBe(read('LICENSE'));
  });
});
