---
'@leed-ai/better-auth-scim-d1': patch
---

Serve the SCIM Groups endpoints under `/scim/v2/Groups` (create, get, list with filters, PUT, PATCH with incremental membership, DELETE). Membership changes recompute role grants and call `projection.reconcileUser` for every affected user in the same D1 batch. Adds the server-only `decommissionSCIMConnection`, `reconcileSCIMProjection` and `decommissionSCIMManagedConnection`, which work in pages of 50 users, one batch per page.
