---
'@leed-ai/better-auth-scim-d1': patch
---

Page the projection of large Group changes. A request reprojects at most `maxInlineProjectionUsers` Better Auth users (default 50) in its own batch and records the rest as pending projection work in the same batch, so a 1,000-member Group change no longer holds D1's writer for one giant batch. Pending work is processed one page per batch by the new server-only `processPendingSCIMProjection` (idempotent, safe to run concurrently under a lease), driven by your own background job when you pass the new `scheduleProjection` option, or otherwise by later SCIM requests for the provisioning domain. Requires the new migration `migrations/0002_scim_d1_projection_pending.sql`; `generateSCIMD1Migrations` generates it for custom table names, and `generateSCIMD1Migration` now returns the complete current schema.
