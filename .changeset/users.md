---
'@leed-ai/better-auth-scim-d1': patch
---

Serve the SCIM Users endpoints under `/scim/v2/Users` (create, get, list with RFC 7644 filters and pagination, PUT, PATCH, DELETE). Each request commits the SCIM User, any new Better Auth user, the identity and projection reconciliation and the statements the hooks return in one D1 batch; `identity.resolveUser` can reject a User with a SCIM error. Adds `acquireActiveSCIMUserLink` for applications that act on a provisioned link in their own batch.
