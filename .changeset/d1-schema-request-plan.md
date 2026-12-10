---
'@leed-ai/better-auth-scim-d1': patch
---

Add the D1 schema (shipped as `migrations/0001_scim_d1.sql`, with `generateSCIMD1Migration` for custom table names) and the request plan that commits each request's writes, with assertions about the state it read, in one `D1Database.batch()`.
