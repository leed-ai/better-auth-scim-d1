// SPDX-License-Identifier: MIT
// `bun run validate:serve`: the example Worker on a local D1 database, a fresh SCIM connection, and,
// when cloudflared is installed, a public quick-tunnel URL for vendor validators. docs/VALIDATION.md.
//
//   PORT=8787                      the local port; a free one when unset or taken
//   PROVISIONING_DOMAIN=validator  the tenant the connection is created for
//   SCIM_CAPTURE_DIR=captures/x    capture mode: write every SCIM request and response there as JSON
//   NO_TUNNEL=1                    do not open a tunnel even if cloudflared is installed
//   PUBLIC_URL=https://...         the public origin of a tunnel you opened yourself to PORT
//
// Runs until Ctrl-C, then stops the Worker and the tunnel.
import type { ChildProcess } from 'node:child_process';

import { type CaptureReceiver, startCaptureReceiver } from './capture-receiver.ts';
import {
  createConnection,
  ensureDevVars,
  freePort,
  type LocalWorker,
  startLocalWorker,
  stopProcessGroup,
} from './local-worker.ts';
import { cloudflaredInstallHelp, onPath, openQuickTunnel } from './tunnel.ts';

async function choosePort(): Promise<number> {
  const requested = Number(process.env['PORT'] ?? 8787);
  const probe = await fetch(`http://127.0.0.1:${requested}/`).then(
    () => true,
    () => false,
  );
  return probe ? await freePort() : requested;
}

async function main(): Promise<void> {
  const vars = ensureDevVars();
  const adminToken = vars['ADMIN_TOKEN'] ?? '';
  const port = await choosePort();
  const children: ChildProcess[] = [];
  let worker: LocalWorker | undefined;
  let receiver: CaptureReceiver | undefined;
  const shutdown = () => {
    worker?.stop();
    for (const child of children) stopProcessGroup(child);
    receiver?.server.close();
  };
  process.once('SIGINT', () => {
    shutdown();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    shutdown();
    process.exit(0);
  });

  try {
    let publicURL = process.env['PUBLIC_URL']?.replace(/\/+$/, '');
    if (!publicURL && process.env['NO_TUNNEL'] !== '1' && onPath('cloudflared')) {
      const tunnel = await openQuickTunnel(port);
      children.push(tunnel.process);
      publicURL = tunnel.url;
    }
    const captureDir = process.env['SCIM_CAPTURE_DIR'];
    if (captureDir) receiver = await startCaptureReceiver(captureDir);
    worker = await startLocalWorker({
      port,
      vars: {
        ...(publicURL ? { BETTER_AUTH_URL: publicURL } : { BETTER_AUTH_URL: `http://127.0.0.1:${port}` }),
        ...(receiver ? { SCIM_CAPTURE_URL: receiver.url } : {}),
      },
      log: (line) => {
        if (/error|✘/i.test(line)) console.error(line);
      },
    });
    const domain = process.env['PROVISIONING_DOMAIN'] ?? `validator-${new Date().toISOString().slice(0, 19)}`;
    const connection = await createConnection(worker.url, adminToken, domain);
    const origin = publicURL ?? worker.url;
    console.log(
      [
        '',
        `Local Worker:         ${worker.url}  (wrangler dev, local D1)`,
        ...(publicURL ? [`Public URL:           ${publicURL}`] : []),
        `SCIM base URL:        ${origin}/api/auth/scim/v2`,
        `Bearer token:         ${connection.token}`,
        `Provisioning domain:  ${domain}`,
        `Connection id:        ${connection.connectionId}`,
        `Credential id:        ${connection.credentialId}`,
        ...(receiver ? [`Capturing to:         ${receiver.directory}`] : []),
        '',
        publicURL
          ? 'Give the identity provider or validator the SCIM base URL and bearer token above.'
          : cloudflaredInstallHelp(port),
        '',
        'Ctrl-C stops everything. The token is shown only now.',
      ].join('\n'),
    );
  } catch (error) {
    shutdown();
    throw error;
  }
  await new Promise(() => undefined);
}

await main();
