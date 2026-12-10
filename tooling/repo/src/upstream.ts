// SPDX-License-Identifier: MIT
// The upstream release this fork tracks, as UPSTREAM.md records it, and the issue the scheduled
// upstream workflow opens when npm has a newer one. Node builtins only: the workflow runs it
// without `bun install`.

/** The npm package this repository is forked from. */
export const UPSTREAM_PACKAGE = '@better-auth/scim';
/** The repository and directory the upstream package is published from. */
export const UPSTREAM_REPOSITORY_URL = 'https://github.com/better-auth/better-auth';
export const UPSTREAM_SOURCE_PATH = 'packages/scim';

const VERSION_ROW = /^\|\s*Version\s*\|\s*`(\d+\.\d+\.\d+)`\s*\|/m;
const STABLE_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** The forked version from UPSTREAM.md's `| Version | \`x.y.z\` |` row; throws when there is none. */
export function recordedUpstreamVersion(markdown: string): string {
  const version = VERSION_ROW.exec(markdown)?.[1];
  if (version === undefined) throw new Error('UPSTREAM.md has no "| Version | `x.y.z` |" row');
  return version;
}

/** A stable version's numeric parts, or undefined for a prerelease or anything that is not x.y.z. */
function stableParts(version: string): [number, number, number] | undefined {
  const match = STABLE_VERSION.exec(version.trim());
  if (match === null) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** True when `candidate` is a stable release later than `recorded`. A prerelease is never newer. */
export function isNewerRelease(candidate: string, recorded: string): boolean {
  const next = stableParts(candidate);
  const current = stableParts(recorded);
  if (current === undefined) throw new Error(`recorded upstream version "${recorded}" is not x.y.z`);
  if (next === undefined) return false;
  for (let index = 0; index < 3; index += 1) {
    const difference = (next[index] ?? 0) - (current[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/** The title of the issue for one upstream release; the workflow opens it at most once. */
export const upstreamIssueTitle = (latest: string, recorded: string): string =>
  `Upstream ${UPSTREAM_PACKAGE} ${latest} is released (this fork is at ${recorded})`;

/** The body of that issue: where to read the change and what bringing it in involves. */
export function upstreamIssueBody(latest: string, recorded: string): string {
  return [
    `npm has \`${UPSTREAM_PACKAGE}@${latest}\`; this repository is forked from \`${recorded}\` (see UPSTREAM.md).`,
    '',
    `- Source diff: ${UPSTREAM_REPOSITORY_URL}/compare/v${recorded}...v${latest} (look under \`${UPSTREAM_SOURCE_PATH}\`)`,
    `- Changelog: ${UPSTREAM_REPOSITORY_URL}/blob/v${latest}/${UPSTREAM_SOURCE_PATH}/CHANGELOG.md`,
    `- npm: https://www.npmjs.com/package/${UPSTREAM_PACKAGE}/v/${latest}`,
    '',
    'To bring it in: port the protocol fixes that apply, then record the new version in UPSTREAM.md and NOTICE ' +
      'and add a changeset. Close this issue without changes if nothing applies, and still record the version ' +
      'so the next check compares against it.',
    '',
  ].join('\n');
}
