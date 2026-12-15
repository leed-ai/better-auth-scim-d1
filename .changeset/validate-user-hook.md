---
'@leed-ai/better-auth-scim-d1': minor
---

`identity.validateUser(input, context)` accepts or refuses the values of every User write that changes a SCIM User: create, `PUT`, `PATCH` and reprovisioning by `externalId`, not only the create that Better Auth's `user.validateUserInfo` sees. It gets the `operation`, the User as the request would leave it (`resource`) and as it was stored (`previous`), and runs before anything is written. A returned `{ action: 'reject', detail, status?, scimType? }` answers a SCIM error, 400 by default, and writes nothing; a `PATCH` that changes nothing does not call it.
