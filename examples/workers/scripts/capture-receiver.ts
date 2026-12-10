// SPDX-License-Identifier: MIT
// Receives the example Worker's captured SCIM exchanges and writes each to a JSON file.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';

/** A local HTTP receiver for capture mode. */
export interface CaptureReceiver {
  /** The URL the Worker posts each exchange to, its `SCIM_CAPTURE_URL`. */
  readonly url: string;
  readonly directory: string;
  readonly server: Server;
}

/**
 * Listens on 127.0.0.1 and writes every exchange the Worker posts to `directory` as
 * `<sequence>-<method>-<resource>.json`, in arrival order.
 */
export async function startCaptureReceiver(directory: string): Promise<CaptureReceiver> {
  const target = resolve(directory);
  mkdirSync(target, { recursive: true });
  let sequence = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      try {
        // Only the Worker's capture mode posts here; its exchanges carry these fields.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const exchange = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          request?: { method?: string; path?: string };
        };
        sequence += 1;
        const resource = (exchange.request?.path ?? '').split('/scim/v2/')[1]?.split('/')[0] ?? 'other';
        const name = `${String(sequence).padStart(5, '0')}-${exchange.request?.method ?? 'X'}-${resource.replace(/[^\w.-]/g, '_')}.json`;
        writeFileSync(join(target, name), `${JSON.stringify(exchange, null, 2)}\n`);
        response.writeHead(204).end();
      } catch {
        response.writeHead(400).end();
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address !== 'object') throw new Error('The capture receiver has no port');
  return { url: `http://127.0.0.1:${address.port}/`, directory: target, server };
}
