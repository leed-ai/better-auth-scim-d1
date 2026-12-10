// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import { findPolicyViolations, type PackageWithImports } from '../src/dependency-policy.ts';
import type { PackageManifest } from '../src/manifest.ts';
import { PEER_POLICY } from '../src/peer-policy.ts';

const pkg = (manifest: PackageManifest, imports: string[] = [], dir = 'packages/x'): PackageWithImports => ({
  dir,
  manifest,
  sourceImports: new Set(imports),
});

const messages = (...packages: PackageWithImports[]): string[] =>
  findPolicyViolations(packages).map(({ message }) => message);

const RANGE = PEER_POLICY['better-auth'] ?? '';

describe('the peer policy', () => {
  it('takes better-auth as a peer from the forked release, with the core packages that release uses', () => {
    expect(PEER_POLICY).toEqual({
      '@better-auth/core': '^1.7.30',
      '@better-auth/utils': '^0.5.2',
      'better-auth': '^1.7.30',
      'better-call': '^1.4.6',
    });
  });
});

describe('findPolicyViolations', () => {
  it('accepts a peer declared by its policy range with a latest devDependency', () => {
    const manifest = {
      peerDependencies: { 'better-auth': RANGE },
      devDependencies: { 'better-auth': '^1.7.31' },
    };
    expect(messages(pkg(manifest, ['better-auth']))).toEqual([]);
  });

  it('rejects a peer listed under dependencies or optionalDependencies', () => {
    expect(
      messages(
        pkg({ dependencies: { 'better-auth': '^1.7.30' } }),
        pkg({ optionalDependencies: { 'better-auth': '^1' } }),
      ),
    ).toEqual([
      `better-auth is listed in dependencies; it must be a peer dependency (${RANGE})`,
      `better-auth is listed in optionalDependencies; it must be a peer dependency (${RANGE})`,
    ]);
  });

  it('rejects exact pins in any dependency field', () => {
    const manifest = {
      peerDependencies: { 'better-auth': RANGE },
      devDependencies: { 'better-auth': '1.7.30', other: '=1.2.3', fine: '~1.2.3' },
    };
    expect(messages(pkg(manifest))).toEqual([
      'devDependencies.better-auth is exact-pinned to "1.7.30"; use a range',
      'devDependencies.other is exact-pinned to "=1.2.3"; use a range',
    ]);
  });

  it('rejects a peer range other than the policy range', () => {
    const manifest = {
      peerDependencies: { 'better-auth': '^1' },
      devDependencies: { 'better-auth': '^1.7.30' },
    };
    expect(messages(pkg(manifest, ['better-auth']))).toEqual([
      `peerDependencies.better-auth is "^1"; the policy range is "${RANGE}"`,
    ]);
  });

  it('rejects source that imports a peer the package does not declare', () => {
    expect(messages(pkg({ devDependencies: { 'better-auth': '^1.7.30' } }, ['better-auth']))).toEqual([
      `source imports better-auth but peerDependencies does not declare it (${RANGE})`,
    ]);
  });

  it('does not require the private root to declare peers', () => {
    expect(
      messages(pkg({ private: true, devDependencies: { 'better-auth': '^1.7.30' } }, ['better-auth'], '.')),
    ).toEqual([]);
  });

  it('requires a declared peer to be installed as a devDependency', () => {
    expect(messages(pkg({ peerDependencies: { 'better-auth': RANGE } }, ['better-auth']))).toEqual([
      'peer better-auth is not a devDependency, so tests would not install the latest version',
    ]);
  });

  it('rejects peerDependenciesMeta for an undeclared peer', () => {
    expect(messages(pkg({ peerDependenciesMeta: { 'better-auth': { optional: true } } }))).toEqual([
      'peerDependenciesMeta names better-auth, which is not a peer dependency',
    ]);
  });

  it('reports both the exact pin and the policy range for an exact-pinned peer', () => {
    const manifest = {
      peerDependencies: { 'better-auth': '1.7.30' },
      devDependencies: { 'better-auth': '^1.7.30' },
    };
    expect(messages(pkg(manifest, ['better-auth']))).toEqual([
      'peerDependencies.better-auth is exact-pinned to "1.7.30"; use a range',
      `peerDependencies.better-auth is "1.7.30"; the policy range is "${RANGE}"`,
    ]);
  });

  it('still rejects a peer in the root manifest dependencies', () => {
    expect(messages(pkg({ private: true, dependencies: { 'better-auth': '^1' } }, [], '.'))).toEqual([
      `better-auth is listed in dependencies; it must be a peer dependency (${RANGE})`,
    ]);
  });

  it('accepts ranges and protocol specs that are not exact pins', () => {
    const manifest = {
      dependencies: { a: '^1.2.3', b: '~1.2.3', c: '>=1 <2', d: 'workspace:*', e: 'link:@leed-ai/x', f: '*' },
    };
    expect(messages(pkg(manifest))).toEqual([]);
  });

  it('ignores imports of packages outside the policy', () => {
    expect(messages(pkg({}, ['fast-check', '@leed-ai/better-auth-scim-d1']))).toEqual([]);
  });

  it('reports every violation in a package, not just the first', () => {
    const manifest = {
      dependencies: { 'better-auth': '^1', other: '4.0.0' },
      peerDependenciesMeta: { kysely: { optional: true } },
    };
    expect(messages(pkg(manifest))).toEqual([
      'dependencies.other is exact-pinned to "4.0.0"; use a range',
      `better-auth is listed in dependencies; it must be a peer dependency (${RANGE})`,
      'peerDependenciesMeta names kysely, which is not a peer dependency',
    ]);
  });

  it('locates each violation by package directory', () => {
    expect(
      findPolicyViolations([
        pkg({ dependencies: { 'better-auth': '^1' } }, [], 'packages/better-auth-scim-d1'),
      ]),
    ).toEqual([
      {
        dir: 'packages/better-auth-scim-d1',
        message: `better-auth is listed in dependencies; it must be a peer dependency (${RANGE})`,
      },
    ]);
  });
});
