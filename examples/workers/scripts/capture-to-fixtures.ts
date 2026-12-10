// SPDX-License-Identifier: MIT
// `bun run capture:fixtures <capture-dir> <out.ts> [--origin https://...]`: turns a capture directory
// (SCIM_CAPTURE_DIR of `bun run validate:serve`) into a TypeScript test fixture, with tokens, emails,
// names and other personal values replaced by placeholders. Read the output before committing it.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';

import { type CapturedExchange, createRedactor } from '../src/capture.ts';

/** The only headers a fixture keeps; the rest (host, client IPs, Cloudflare and tunnel headers) are dropped. */
const KEPT_REQUEST_HEADERS = new Set(['accept', 'content-type', 'user-agent']);
const KEPT_RESPONSE_HEADERS = new Set(['content-type', 'location']);

function keep(headers: Readonly<Record<string, string>>, names: ReadonlySet<string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => names.has(name.toLowerCase())));
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { origin: { type: 'string' } },
});
const [directory, output] = positionals;
if (!directory || !output) {
  console.error('Usage: bun run capture:fixtures <capture-dir> <out.ts> [--origin https://<public host>]');
  process.exit(1);
}

const files = readdirSync(directory)
  .filter((name) => name.endsWith('.json'))
  .toSorted();
const exchanges = files.map(
  // Every file in a capture directory is one exchange the receiver wrote.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  (name) => JSON.parse(readFileSync(join(directory, name), 'utf8')) as CapturedExchange,
);
const host = exchanges.find((exchange) => exchange.request.headers['host'])?.request.headers['host'];
const origin = values.origin ?? (host ? `https://${host}` : undefined);
const redacted = createRedactor(origin)(
  exchanges.map((exchange) => ({
    ...exchange,
    capturedAt: '2026-01-01T00:00:00.000Z',
    request: { ...exchange.request, headers: keep(exchange.request.headers, KEPT_REQUEST_HEADERS) },
    response: { ...exchange.response, headers: keep(exchange.response.headers, KEPT_RESPONSE_HEADERS) },
  })),
);
const name = basename(output, '.ts').replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) =>
  next ? next.toUpperCase() : '',
);
writeFileSync(
  output,
  [
    '// SPDX-License-Identifier: MIT',
    `// Captured SCIM traffic (${redacted.length} requests), redacted by \`bun run capture:fixtures\`.`,
    '// Each entry is one request the identity provider sent and the response it got, in order.',
    `export const ${name} = ${JSON.stringify(redacted, null, 2)} as const;`,
    '',
  ].join('\n'),
);
console.log(
  `Wrote ${redacted.length} exchanges to ${output}. Read it for anything personal before committing.`,
);
