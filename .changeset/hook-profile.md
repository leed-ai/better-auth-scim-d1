---
'@leed-ai/better-auth-scim-d1': patch
---

Give `identity.reconcileUser` and `projection.reconcileUser` the user's profile and whether the request created the user: `profile` (`scimUserId`, `connectionId`, `userName`, primary `email`, `name` with `givenName`, `familyName` and `formatted`, `displayName`, `externalId`, `active`) taken from the SCIM User as the request wrote it, and `isNewUser`. A hook can now insert its application's own rows on the create that makes the user, without reading the not-yet-committed Better Auth user.
