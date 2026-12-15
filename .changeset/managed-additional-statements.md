---
'@leed-ai/better-auth-scim-d1': minor
---

`createSCIMManagedConnection`, `rotateSCIMManagedCredential` and `revokeSCIMManagedCredential` take an optional `additionalStatements` in their body: prepared D1 statements, or a function `(change, { database })` returning them, committed in the same batch as the change after the plugin's own writes. The function form gets the ids the plugin generates (`operation`, `connectionId`, `credentialId`, `provisioningDomainId`, `actorId`, `now`), so a host's audit row for a token change commits or rolls back with it instead of being written separately.

When one of these statements fails and the plugin's own writes would have succeeded, the endpoint throws `SCIMAdditionalStatementsError` (exported, with the database error as its `cause`) without retrying, instead of reporting a constraint the caller's statement broke as a concurrent change.
