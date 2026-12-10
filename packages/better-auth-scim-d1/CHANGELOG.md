# @leed-ai/better-auth-scim-d1

## 0.0.1

### Patch Changes

- [#5](https://github.com/leed-ai/better-auth-scim-d1/pull/5) [`75eac59`](https://github.com/leed-ai/better-auth-scim-d1/commit/75eac59baf4f95a102cf5e22140f267c3f906348) Thanks [@kingmesal](https://github.com/kingmesal)! - Authenticate SCIM requests with static, application-verified or managed bearer credentials, and add the server-only managed connection endpoints: create, list, get, rotate and revoke credentials (HMAC digests, expiry, `maxActiveCredentials` rotation overlap) and list events, each change committed in one D1 batch.

- [#3](https://github.com/leed-ai/better-auth-scim-d1/pull/3) [`fc98927`](https://github.com/leed-ai/better-auth-scim-d1/commit/fc98927fa9cfbfa6f097ce60f248f278b4fdc36b) Thanks [@kingmesal](https://github.com/kingmesal)! - Add the D1 schema (shipped as `migrations/0001_scim_d1.sql`, with `generateSCIMD1Migration` for custom table names) and the request plan that commits each request's writes, with assertions about the state it read, in one `D1Database.batch()`.

- [#8](https://github.com/leed-ai/better-auth-scim-d1/pull/8) [`e01495d`](https://github.com/leed-ai/better-auth-scim-d1/commit/e01495d0500ada87b8f3274e146fd4ae30c263df) Thanks [@kingmesal](https://github.com/kingmesal)! - Serve `/scim/v2/ServiceProviderConfig`, `/scim/v2/ResourceTypes` and `/scim/v2/Schemas` (bulk, sort, ETags and password changes advertised as unsupported), and advertise `displayName` as a User filter attribute.

- [#7](https://github.com/leed-ai/better-auth-scim-d1/pull/7) [`9686564`](https://github.com/leed-ai/better-auth-scim-d1/commit/9686564e5edf985a5a049a30e93fe39fbbfb4647) Thanks [@kingmesal](https://github.com/kingmesal)! - Serve the SCIM Groups endpoints under `/scim/v2/Groups` (create, get, list with filters, PUT, PATCH with incremental membership, DELETE). Membership changes recompute role grants and call `projection.reconcileUser` for every affected user in the same D1 batch. Adds the server-only `decommissionSCIMConnection`, `reconcileSCIMProjection` and `decommissionSCIMManagedConnection`, which work in pages of 50 users, one batch per page.

- [#9](https://github.com/leed-ai/better-auth-scim-d1/pull/9) [`6d36360`](https://github.com/leed-ai/better-auth-scim-d1/commit/6d363607da2649bfbabc0baa9b450ca60bd02d13) Thanks [@kingmesal](https://github.com/kingmesal)! - Document the plugin: a Workers and D1 example with a managed connection, token rotation and a projection hook, the hook contracts, the differences from `@better-auth/scim`, and the package's entry points.

- [#10](https://github.com/leed-ai/better-auth-scim-d1/pull/10) [`cf10f18`](https://github.com/leed-ai/better-auth-scim-d1/commit/cf10f18df606b650fd7b25f0f9529f8cf74dd6e7) Thanks [@kingmesal](https://github.com/kingmesal)! - First release.

- [#6](https://github.com/leed-ai/better-auth-scim-d1/pull/6) [`9ef2e96`](https://github.com/leed-ai/better-auth-scim-d1/commit/9ef2e96691c6903bdcbc3d1e8132e7471c2c3d6e) Thanks [@kingmesal](https://github.com/kingmesal)! - Serve the SCIM Users endpoints under `/scim/v2/Users` (create, get, list with RFC 7644 filters and pagination, PUT, PATCH, DELETE). Each request commits the SCIM User, any new Better Auth user, the identity and projection reconciliation and the statements the hooks return in one D1 batch; `identity.resolveUser` can reject a User with a SCIM error. Adds `acquireActiveSCIMUserLink` for applications that act on a provisioned link in their own batch.
