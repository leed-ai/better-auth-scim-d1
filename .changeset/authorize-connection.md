---
'@leed-ai/better-auth-scim-d1': minor
---

`authorizeConnection(input, context)` lets the host refuse SCIM for a connection whose token is genuine: a tenant that is not entitled, has no verified domain, or is suspended. It runs on every authenticated SCIM request after the bearer token is verified, its scope checked and its connection resolved, with the `connection`, the verified `principal` and the `request`, and before the request reads or writes anything (pending projection work included). A returned `{ action: 'reject', detail, status?, scimType? }` answers a SCIM error, 403 by default. Hosts no longer need to verify the bearer token themselves in a `before` hook to find the tenant.

Only `undefined` or exactly `{ action: 'allow' }` lets a request through; any other answer is treated as a bug in the hook and answers a SCIM 500. A refused request writes nothing: a managed token's `last_used_at` and the move of its digest to the current hash key are now written only after the request is authorized (and after its scope check), not when the token is verified. `POST /Users/.search` and `/Groups/.search` reach the hook as the `GET` requests they are rewritten to.
