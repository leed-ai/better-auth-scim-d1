# Example Worker

A Worker with a D1 binding that will serve the SCIM plugin under Better Auth, the target for Okta's SCIM test suite and Microsoft's SCIM Validator. While the plugin is a pre-release scaffold, `GET /health` reports the plugin id and whether the D1 binding answers, and every other path answers a SCIM `501` error.

```bash
bun run dev      # wrangler dev on http://localhost:8787, with a local D1 database
bun run build    # wrangler deploy --dry-run --outdir dist (CI builds it this way; nothing deploys it)
bun run test     # tests inside workerd via @cloudflare/vitest-plugin
```

Configuration is in [`wrangler.jsonc`](wrangler.jsonc). To deploy your own copy, create a database with `wrangler d1 create` and put its id in `d1_databases`.
