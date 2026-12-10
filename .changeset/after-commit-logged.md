---
'@leed-ai/better-auth-scim-d1': patch
---

Work that runs after a request's batch commits (removing deleted sessions from Better Auth's `secondaryStorage`, `scheduleProjection`) no longer turns a committed SCIM change into an error response when it fails: each failure is logged through Better Auth's logger and the remaining callbacks still run.
