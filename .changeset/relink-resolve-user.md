---
'@leed-ai/better-auth-scim-d1': minor
---

A SCIM User re-created with the `externalId` of a deleted one now passes `identity.resolveUser` before it is relinked. The hook gets `relink: { userId, profile }`, naming the Better Auth user the tombstone relinks to; a `reject` answers its SCIM error and leaves the tombstone and every table as they were, and any other answer relinks as before (the target cannot change). Before, relinks skipped `resolveUser`, so a person the host would now refuse was provisioned again. Hosts with a `resolveUser` hook are now also called on relinks.
