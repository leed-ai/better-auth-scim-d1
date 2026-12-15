---
'@leed-ai/better-auth-scim-d1': minor
---

Sessions are deleted only on the request that deactivates a user. Before, every request that touched a user with no active SCIM source deleted all of their sessions again, so a later `PATCH`, a periodic sync, a Group change or a replay of an already deactivated user signed them out of sessions they had opened since. Now the deletion runs only when the request moves the user from active to inactive: a deactivation, the deletion of the last active SCIM User, or the decommissioning of the connection the last active one came from.

Hosts can scope or veto the deletion:

- `identity.revokeSessions: false` turns the plugin's session deletion off, for hosts that revoke sessions themselves (for example per provisioning domain) from a reconcile hook.
- `SCIMIdentityState.deactivated` and `SCIMProjectedUserState.deactivated` report that transition to the reconcile hooks (per provisioning domain for the projection).
- `keepSessions()` on the reconcile hook context keeps the user's sessions in this request, for a host that refuses to apply a deactivation (such as a tenant's last administrator).

`deactivated` on both reconcile states and `keepSessions` on `SCIMReconcileContext` are new required members. Code that only receives these objects is unaffected, but code that builds them itself (for example test doubles that call a reconcile hook directly) must add them. A user whose SCIM Users are all on connections retired before the request stays inactive: replaying its projection or decommissioning another connection of its provisioning domain does not report it as deactivated or delete its sessions again.
