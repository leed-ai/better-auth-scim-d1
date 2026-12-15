---
'@leed-ai/better-auth-scim-d1': minor
---

`authorizeConnection(input, context)` lets the host refuse SCIM for a connection whose token is genuine: a tenant that is not entitled, has no verified domain, or is suspended. It runs on every authenticated SCIM request after the bearer token is verified, its scope checked and its connection resolved, with the `connection`, the verified `principal` and the `request`, and before the request reads or writes anything (pending projection work included). A returned `{ action: 'reject', detail, status?, scimType? }` answers a SCIM error, 403 by default. Hosts no longer need to verify the bearer token themselves in a `before` hook to find the tenant.
