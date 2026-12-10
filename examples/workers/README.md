# Example Worker

Better Auth on Cloudflare Workers with D1 and `@leed-ai/better-auth-scim-d1`: the example from the [repository README](../../README.md), runnable. It is the target for Okta's SCIM test suite and Microsoft's SCIM Validator ([docs/VALIDATION.md](../../docs/VALIDATION.md)). CI builds and tests it; nothing in this repository deploys it.

| Path                           | What it serves                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------- |
| `/api/auth/*`                  | Better Auth, including the SCIM endpoints under `/api/auth/scim/v2`.                            |
| `POST /admin/scim/connections` | Creates a managed SCIM connection for `provisioningDomainId` and returns its first token, once. |
| `POST /admin/scim/rotate`      | Issues a second token for `connectionId`; both work until the old one is revoked or expires.    |
| `POST /admin/scim/revoke`      | Revokes `credentialId` of `connectionId` at once.                                               |
| `GET /health`                  | Whether the D1 binding answers.                                                                 |

The admin routes require `Authorization: Bearer <ADMIN_TOKEN>`. They are the example's own routes over the plugin's server-only management API; the plugin itself never exposes connection management over HTTP.

[`src/example.ts`](src/example.ts) configures the plugin: managed connections with two live tokens for rotation, Microsoft Entra's classic Group marker accepted, Groups named "Admins" mapped to the `admin` role and every other Group to `member`, and a projection hook that keeps the application's `app_membership` table in step by returning statements that commit with each SCIM change.

## Run it

```bash
cat > .dev.vars <<'VARS'
BETTER_AUTH_SECRET=<32 or more random characters>
SCIM_CREDENTIAL_HASH_SECRET=<32 or more random characters>
ADMIN_TOKEN=<16 or more random characters>
VARS
bun run dev      # applies migrations/ to the local D1 database, then wrangler dev on http://localhost:8787
bun run build    # wrangler deploy --dry-run --outdir dist (CI builds it this way)
bun run test     # the example's tests inside workerd
```

`openssl rand -base64 48` makes a suitable secret. `.dev.vars` is git-ignored.

For validation runs ([docs/VALIDATION.md](../../docs/VALIDATION.md)):

```bash
bun run validate:serve           # wrangler dev, a fresh SCIM connection, and a cloudflared quick tunnel when installed
bun run test:conformance:local   # scim2-tester against the Worker on a fresh local D1 (needs uv); CI runs it
bun run capture:fixtures <dir> <out.ts>   # redact a SCIM_CAPTURE_DIR capture into a test fixture
```

With `SCIM_CAPTURE_URL` set (`validate:serve` sets it when `SCIM_CAPTURE_DIR` is given), [`src/capture.ts`](src/capture.ts) posts every SCIM request and response, without the Authorization header, to that URL.

[`migrations/`](migrations) holds Better Auth's tables, the plugin's first migration, the example application's table and the plugin's second migration (copies of the package's, checked by the tests), applied in that order. To deploy your own copy, create a database with `wrangler d1 create`, put its id in [`wrangler.jsonc`](wrangler.jsonc), set the three secrets with `wrangler secret put`, and run `wrangler d1 migrations apply DB --remote`.
