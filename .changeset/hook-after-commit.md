---
'@leed-ai/better-auth-scim-d1': patch
---

Add `afterCommit(callback)` to the reconcile hooks' context and to `identity.resolveUser`'s, for side effects that are not SQL (cache invalidation, notifications). Callbacks run only after the request's batch commits; one that fails is logged through Better Auth's logger and never changes the SCIM response.
