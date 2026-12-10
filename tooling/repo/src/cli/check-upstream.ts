// SPDX-License-Identifier: MIT
// Opens a GitHub issue when npm's `latest` @better-auth/scim is newer than the version UPSTREAM.md
// records, unless an issue with the same title already exists (open or closed):
//   bun tooling/repo/src/cli/check-upstream.ts [--dry-run]
// Uses `gh` with GH_TOKEN in CI or the operator's own login locally. Imports Node builtins and
// builtins-only modules (no `bun install`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { REPO_ROOT } from '../repo-root.ts';
import {
  isNewerRelease,
  recordedUpstreamVersion,
  UPSTREAM_PACKAGE,
  upstreamIssueBody,
  upstreamIssueTitle,
} from '../upstream.ts';

const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean', default: false } } });
const recorded = recordedUpstreamVersion(readFileSync(join(REPO_ROOT, 'UPSTREAM.md'), 'utf8'));
const latest = execFileSync('npm', ['view', UPSTREAM_PACKAGE, 'version'], { encoding: 'utf8' }).trim();

if (!isNewerRelease(latest, recorded)) {
  console.log(`${UPSTREAM_PACKAGE}: latest is ${latest}; this fork records ${recorded}. Nothing to do.`);
  process.exit(0);
}

const title = upstreamIssueTitle(latest, recorded);
const found: unknown = JSON.parse(
  execFileSync(
    'gh',
    [
      'issue',
      'list',
      '--state',
      'all',
      '--limit',
      '100',
      '--search',
      `"${title}" in:title`,
      '--json',
      'title',
    ],
    { encoding: 'utf8' },
  ),
);
const exists =
  Array.isArray(found) &&
  found.some(
    (issue: unknown) => typeof issue === 'object' && issue !== null && Reflect.get(issue, 'title') === title,
  );
if (exists) {
  console.log(`An issue already exists: ${title}`);
  process.exit(0);
}
if (values['dry-run']) {
  console.log(`Dry run: would open "${title}".\n\n${upstreamIssueBody(latest, recorded)}`);
  process.exit(0);
}
execFileSync('gh', ['issue', 'create', '--title', title, '--body', upstreamIssueBody(latest, recorded)], {
  stdio: 'inherit',
});
