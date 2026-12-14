---
'@leed-ai/better-auth-scim-d1': minor
---

Managed credential digests can use a rotatable key ring: `managedConnections.credentialHashKeys` (`{ currentVersion, keys }`) in place of `credentialHashSecret`, which stays accepted as a ring of one at key version 1. Each digest records its key version in `hash_version` (`v1` is key version 1, `v1:k<n>` key version `n`), so existing rows need no migration. A token is verified with the key its digest names and, when that is not the current key, its digest is moved to the current key in the same request; a token whose key version is missing from the ring is refused. Issued and rotated tokens always use the current key. `countSCIMManagedCredentialKeyVersions` reports how many active credentials each key version still holds, so a retired key can be removed safely.
