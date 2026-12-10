// SPDX-License-Identifier: MIT
// Runs the example Worker locally with `wrangler dev` and a local D1 database, for validation runs.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The example Worker's directory, where wrangler.jsonc and .dev.vars live. */
export const EXAMPLE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A port on 127.0.0.1 nothing is listening on. */
export async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('No port was assigned'));
      });
    });
  });
}

const secret = () => randomBytes(32).toString('base64url');

/**
 * The example's secrets from `.dev.vars`, written first with fresh random values when the file does
 * not exist. `.dev.vars` is git-ignored.
 */
export function ensureDevVars(): Record<string, string> {
  const path = join(EXAMPLE_DIR, '.dev.vars');
  try {
    // `wx` creates the file only if it does not exist, so an existing one is never overwritten.
    writeFileSync(
      path,
      `BETTER_AUTH_SECRET=${secret()}\nSCIM_CREDENTIAL_HASH_SECRET=${secret()}\nADMIN_TOKEN=${secret()}\n`,
      { mode: 0o600, flag: 'wx' },
    );
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
  const vars: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match?.[1] && match[2] !== undefined) vars[match[1]] = match[2];
  }
  if (!vars['ADMIN_TOKEN']) throw new Error(`${path} has no ADMIN_TOKEN`);
  return vars;
}

/** A running `wrangler dev`. */
export interface LocalWorker {
  /** The local origin, `http://127.0.0.1:<port>`. */
  readonly url: string;
  readonly process: ChildProcess;
  stop(): void;
}

const wrangler = (args: string[]) => ['wrangler', ...args];

/** Stops a child started with `detached: true`, and everything it started. */
export function stopProcessGroup(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

/**
 * Applies the example's migrations to a local D1 database (under `persistTo`, or `.wrangler/state`)
 * and starts `wrangler dev` on `port` with these variables, resolving once `/health` answers.
 */
export async function startLocalWorker(options: {
  readonly port: number;
  readonly vars?: Readonly<Record<string, string>>;
  readonly persistTo?: string;
  readonly log?: (line: string) => void;
}): Promise<LocalWorker> {
  const persist = options.persistTo ? ['--persist-to', options.persistTo] : [];
  const migrate = spawnSync('bunx', wrangler(['d1', 'migrations', 'apply', 'DB', '--local', ...persist]), {
    cwd: EXAMPLE_DIR,
    encoding: 'utf8',
  });
  if (migrate.status !== 0) {
    throw new Error(`Applying the migrations failed:\n${migrate.stdout}${migrate.stderr}`);
  }
  const vars = Object.entries(options.vars ?? {}).flatMap(([name, value]) => ['--var', `${name}:${value}`]);
  const child = spawn(
    'bunx',
    wrangler([
      'dev',
      '--ip',
      '127.0.0.1',
      '--port',
      String(options.port),
      '--inspector-port',
      String(await freePort()),
      '--show-interactive-dev-session=false',
      ...persist,
      ...vars,
    ]),
    // Its own process group, so stopping it also stops wrangler's workerd.
    { cwd: EXAMPLE_DIR, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );
  const forward = (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) if (line.trim()) options.log?.(line);
  };
  child.stdout.on('data', forward);
  child.stderr.on('data', forward);
  const url = `http://127.0.0.1:${options.port}`;
  const stop = () => stopProcessGroup(child);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`wrangler dev exited with ${child.exitCode}`);
    const healthy = await fetch(`${url}/health`)
      .then((response) => response.ok)
      .catch(() => false);
    if (healthy) return { url, process: child, stop };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  stop();
  throw new Error('wrangler dev did not answer /health within 60 seconds');
}

/** A managed SCIM connection the example's admin route created, with its one-time token. */
export interface CreatedConnection {
  readonly connectionId: string;
  readonly credentialId: string;
  readonly token: string;
}

/** Creates a managed SCIM connection for a provisioning domain through the example's admin route. */
export async function createConnection(
  workerURL: string,
  adminToken: string,
  provisioningDomainId: string,
): Promise<CreatedConnection> {
  const response = await fetch(`${workerURL}/admin/scim/connections`, {
    method: 'POST',
    headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ provisioningDomainId }),
  });
  if (response.status !== 201) {
    throw new Error(`Creating a connection answered ${response.status}: ${await response.text()}`);
  }
  // The admin route answers the plugin's createSCIMManagedConnection result.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const created = (await response.json()) as {
    token: string;
    connection: { connectionId: string };
    credential: { credentialId: string };
  };
  return {
    connectionId: created.connection.connectionId,
    credentialId: created.credential.credentialId,
    token: created.token,
  };
}
