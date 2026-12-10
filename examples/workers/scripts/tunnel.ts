// SPDX-License-Identifier: MIT
// Opens a Cloudflare quick tunnel to the local Worker when `cloudflared` is installed.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';

/** Whether a command is on PATH. */
export function onPath(command: string): boolean {
  return spawnSync('sh', ['-c', `command -v ${command}`], { stdio: 'ignore' }).status === 0;
}

/** How to install `cloudflared` from Cloudflare's official release binaries, for this machine. */
export function cloudflaredInstallHelp(port: number): string {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const download =
    process.platform === 'darwin'
      ? `brew install cloudflared   # or the .tgz from the releases page below`
      : [
          `curl -fsSL -o ~/.local/bin/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`,
          'chmod +x ~/.local/bin/cloudflared   # any directory on PATH works; no root needed',
        ].join('\n  ');
  return [
    'cloudflared is not on PATH, so no public URL was opened. Install it from the official binaries:',
    `  ${download}`,
    '  (all builds: https://github.com/cloudflare/cloudflared/releases)',
    'then run this script again: it opens the tunnel and serves meta.location from its URL. Or open any',
    'tunnel to a fixed port yourself and pass its public origin:',
    `  cloudflared tunnel --url http://127.0.0.1:${port}   # in another terminal`,
    `  PORT=${port} PUBLIC_URL=https://<printed host> bun run validate:serve`,
  ].join('\n');
}

/** A running quick tunnel and its public URL. */
export interface QuickTunnel {
  readonly url: string;
  readonly process: ChildProcess;
}

/** Starts `cloudflared tunnel --url` to the local port and resolves with the trycloudflare.com URL it prints. */
export async function openQuickTunnel(port: number): Promise<QuickTunnel> {
  const child = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('cloudflared printed no URL within 30 seconds')), 30_000);
    const scan = (chunk: Buffer) => {
      const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(chunk.toString());
      if (!match) return;
      clearTimeout(timer);
      resolve({ url: match[0], process: child });
    };
    child.stdout.on('data', scan);
    child.stderr.on('data', scan);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`cloudflared exited with ${code}`));
    });
  });
}
