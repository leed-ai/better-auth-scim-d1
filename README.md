# better-auth-scim-d1

SCIM 2.0 provisioning for [Better Auth](https://www.better-auth.com) on [Cloudflare D1](https://developers.cloudflare.com/d1/). Identity providers such as Okta and Microsoft Entra ID create, update and deactivate users and groups in your application through standard SCIM endpoints, and every change commits atomically in D1.

> **Status: pre-release, under development.** The repository, toolchain and release process are in place; the plugin itself is being built. Nothing is published to npm yet, and the API below will change.

## Why it exists

Better Auth ships a SCIM plugin, [`@better-auth/scim`](https://www.npmjs.com/package/@better-auth/scim). It needs a database with **interactive transactions**: it reads, decides and writes inside one transaction callback, and refuses to run on a database without them (`SCIM_REQUIRES_NATIVE_TRANSACTIONS`).

D1 has no interactive transactions. It has **atomic batches**: a list of statements that commit together or not at all. This fork keeps the upstream protocol layer and redesigns its storage around that model:

- **One atomic batch per request.** Each request reads everything it needs, decides, then commits all of its writes in a single `D1Database.batch()`. A failure leaves nothing behind.
- **Hooks contribute statements instead of writing.** Reconcile hooks get a read-only context and return prepared statements that join the request's batch, so your own changes commit or fail with the SCIM change.
- **Concurrency by constraints.** Unique indexes catch parallel requests for the same person; a constraint failure is re-read and answered as a SCIM `uniqueness` error, or retried once when the request is idempotent.

## Install

Not published yet. Once it is:

```bash
npm install @leed-ai/better-auth-scim-d1 better-auth
```

`better-auth` (`^1.7.30`) is a peer dependency: install it in your application, and the plugin uses your copy.

```ts
import { betterAuth } from 'better-auth';
import { scimD1 } from '@leed-ai/better-auth-scim-d1';

export const createAuth = (env: { DB: D1Database }) =>
  betterAuth({
    // ...your Better Auth options
    plugins: [scimD1({ database: env.DB })],
  });
```

## Packages

| Path                                                           | What it is                                                                                           |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`packages/better-auth-scim-d1`](packages/better-auth-scim-d1) | `@leed-ai/better-auth-scim-d1`, the published plugin.                                                |
| [`examples/workers`](examples/workers)                         | A Worker with a D1 binding, the target for vendor SCIM validators. Built in CI, never deployed here. |

## Upstream and license

MIT, see [LICENSE](LICENSE). This project is derived from `@better-auth/scim` 1.7.30, also MIT; [NOTICE](NOTICE) carries its copyright notice and [UPSTREAM.md](UPSTREAM.md) records the exact source and how new upstream releases are tracked.

## Development

```bash
bun install
bun run verify      # format, lint and type-check (Vite+), test and build every package, repository policy checks
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the layout, the rules the checks enforce, and how releases work. Report security problems privately; see [SECURITY.md](SECURITY.md).
