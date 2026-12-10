// SPDX-License-Identifier: MIT
// `bun run test:conformance:local`: runs the open-source SCIM conformance tester scim2-tester (through
// scim2-cli, with uvx) against the example Worker on a fresh local D1 database. Needs `uv`.
//
// Exits non-zero when the tester reports an error that is not one of the documented deviations
// below. SCIM_CONFORMANCE_REPORT=path also writes the tester's JSON Lines report there.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createConnection, ensureDevVars, freePort, startLocalWorker } from './local-worker.ts';
import { onPath } from './tunnel.ts';

/** The scim2-cli release the check runs; scim2-tester comes with it. */
const SCIM2_CLI = 'scim2-cli==0.8.0';

/**
 * Checks whose failure is a deliberate behavior of the plugin, with the reason. A result matches by
 * the tester's check title, resource type and, when given, attribute.
 */
const DOCUMENTED_DEVIATIONS: readonly {
  title: string;
  resourceType: string;
  attribute?: string;
  reason: string;
}[] = [
  {
    title: 'check_remove_attribute',
    resourceType: 'User',
    attribute: 'displayName',
    reason: 'displayName falls back to name.formatted, then the primary email; it is never unassigned',
  },
  {
    title: 'check_remove_attribute',
    resourceType: 'User',
    attribute: 'name',
    reason: 'name.formatted falls back to displayName, then the primary email; it is never unassigned',
  },
  {
    title: 'check_remove_attribute',
    resourceType: 'User',
    attribute: 'active',
    reason: 'a User without active is active, as Okta and Entra expect',
  },
  ...['search_with_attributes', 'search_with_excluded_attributes'].flatMap((title) =>
    ['User', 'Group'].map((resourceType) => ({
      title,
      resourceType,
      reason:
        'the tester searches at the root (/.search), which answers 501; /Users/.search and /Groups/.search work',
    })),
  ),
];

interface TesterResult {
  readonly id?: string;
  readonly title?: string;
  readonly resource_type?: string | null;
  readonly attribute?: string | null;
  readonly status?: string;
  readonly reason?: string;
}

function describe(result: TesterResult): string {
  return `${result.id ?? result.title ?? ''}: ${result.reason ?? ''}`;
}

function isDocumented(result: TesterResult): string | undefined {
  return DOCUMENTED_DEVIATIONS.find(
    (deviation) =>
      deviation.title === result.title &&
      deviation.resourceType === result.resource_type &&
      (deviation.attribute === undefined || deviation.attribute === result.attribute),
  )?.reason;
}

async function main(): Promise<number> {
  if (!onPath('uvx')) {
    console.error('uvx is not on PATH. Install uv: https://docs.astral.sh/uv/getting-started/installation/');
    return 1;
  }
  const vars = ensureDevVars();
  const port = await freePort();
  const state = mkdtempSync(join(tmpdir(), 'scim-conformance-'));
  const worker = await startLocalWorker({
    port,
    persistTo: state,
    vars: { BETTER_AUTH_URL: `http://127.0.0.1:${port}` },
  });
  try {
    const connection = await createConnection(worker.url, vars['ADMIN_TOKEN'] ?? '', 'conformance');
    const base = `${worker.url}/api/auth/scim/v2`;
    const authorization = `Bearer ${connection.token}`;
    // Better Auth users need an email, so the plugin refuses a User with neither an email-shaped
    // userName nor an email. scim2-tester fills only required attributes, so it is handed the
    // server's schemas with emails marked required, which makes it send one.
    // The plugin's /Schemas ListResponse.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const listed = (await (await fetch(`${base}/Schemas`, { headers: { authorization } })).json()) as {
      Resources: { id: string; attributes: { name: string; required?: boolean }[] }[];
    };
    for (const schema of listed.Resources) {
      for (const attribute of schema.attributes) {
        if (schema.id.endsWith(':core:2.0:User') && attribute.name === 'emails') attribute.required = true;
      }
    }
    const schemas = join(state, 'schemas.json');
    writeFileSync(schemas, JSON.stringify(listed.Resources));
    const run = spawnSync(
      'uvx',
      ['--from', SCIM2_CLI, 'scim2', '--url', base, '-s', schemas, 'test', '--format', 'jsonl'],
      { encoding: 'utf8', env: { ...process.env, SCIM_CLI_HEADERS: `Authorization: ${authorization}` } },
    );
    if (process.env['SCIM_CONFORMANCE_REPORT'])
      writeFileSync(process.env['SCIM_CONFORMANCE_REPORT'], run.stdout);
    const results = run.stdout
      .split('\n')
      .filter((line) => line.trim().startsWith('{'))
      // scim2-tester's JSON Lines report: one result object per line.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((line) => JSON.parse(line) as TesterResult);
    if (results.length === 0) {
      console.error(`scim2-tester produced no results:\n${run.stdout}${run.stderr}`);
      return 1;
    }
    const counts = new Map<string, number>();
    const unexpected: TesterResult[] = [];
    for (const result of results) {
      const status = (result.status ?? 'unknown').toUpperCase();
      counts.set(status, (counts.get(status) ?? 0) + 1);
      if (status !== 'ERROR' && status !== 'CRITICAL') continue;
      const reason = isDocumented(result);
      if (reason) console.log(`documented  ${describe(result)}\n            (${reason})`);
      else unexpected.push(result);
    }
    for (const result of unexpected) console.error(`FAILED      ${describe(result)}`);
    console.log(
      `\nscim2-tester: ${[...counts].map(([status, n]) => `${n} ${status.toLowerCase()}`).join(', ')}`,
    );
    return unexpected.length === 0 ? 0 : 1;
  } finally {
    worker.stop();
    rmSync(state, { recursive: true, force: true });
  }
}

process.exitCode = await main();
