# better-auth-scim-d1

SCIM 2.0 provisioning for [Better Auth](https://www.better-auth.com) on [Cloudflare D1](https://developers.cloudflare.com/d1/). Identity providers such as Okta and Microsoft Entra ID create, update, deactivate and delete users and groups in your application through standard SCIM endpoints, and every change commits atomically in D1.

> **Status: pre-release.** The plugin is feature-complete against the design below and tested on D1, but nothing is published to npm yet and the API may still change before 0.1.0.

## Why it exists

Better Auth ships a SCIM plugin, [`@better-auth/scim`](https://www.npmjs.com/package/@better-auth/scim). It needs a database with **interactive transactions**: it reads, decides and writes inside one transaction callback, and refuses to run on a database without them (`SCIM_REQUIRES_NATIVE_TRANSACTIONS`).

D1 has no interactive transactions. It has **atomic batches**: a list of statements that commit together or not at all. This fork keeps the upstream protocol layer and redesigns its storage around that model:

- **One atomic batch per request.** Each request reads everything it needs, decides, then commits all of its writes in a single `D1Database.batch()`. A failure leaves nothing behind.
- **Hooks contribute statements instead of writing.** Reconcile hooks get a read-only context and return prepared statements that join the request's batch, so your own changes (memberships, sessions, audit rows) commit or fail with the SCIM change.
- **Concurrency by constraints.** Unique indexes catch parallel requests for the same person, and each batch asserts that the rows it decided from are unchanged. A request that loses a race is decided again from fresh reads, and answers RFC 7644 `uniqueness` (409) when the other request took its user name or external id.

## Install

Not published yet. Once it is:

```bash
npm install @leed-ai/better-auth-scim-d1 better-auth
```

`better-auth` (`^1.7.30`) is a peer dependency, with `@better-auth/core`, `@better-auth/utils` and `better-call` at the versions Better Auth itself uses.

## Example: Better Auth on Workers with SCIM

The complete, tested version of this example is [`examples/workers`](examples/workers).

### 1. Create the tables

Apply Better Auth's tables first, then the plugin's. The plugin ships its schema as [`migrations/0001_scim_d1.sql`](packages/better-auth-scim-d1/migrations/0001_scim_d1.sql); copy it into your Worker's `migrations` directory after Better Auth's and run:

```bash
wrangler d1 migrations apply DB --local   # and --remote when you deploy
```

If you rename the plugin's tables, or Better Auth's user table is not `user`, generate the file instead:

```ts
import { generateSCIMD1Migration } from '@leed-ai/better-auth-scim-d1/migration';

const sql = generateSCIMD1Migration({
  tables: { user: 'directory_user' },
  betterAuthUser: { table: 'account_holder' },
});
```

and pass the same `tables` to the plugin.

### 2. Add the plugin

```ts
import { betterAuth } from 'better-auth';
import { scimD1 } from '@leed-ai/better-auth-scim-d1';

export function createAuth(env: Env, baseURL: string) {
  return betterAuth({
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    plugins: [
      scimD1({
        database: env.DB,
        // Connections and bearer tokens live in D1; tokens are stored as HMAC digests.
        managedConnections: {
          credentialHashSecret: env.SCIM_CREDENTIAL_HASH_SECRET, // at least 32 characters
          maxActiveCredentials: 2, // the current token and the one being rotated out
        },
        identity: {
          // Create or link the Better Auth user, or refuse the SCIM User with a SCIM error.
          async resolveUser({ resource }, { database }) {
            const domain = resource.primaryEmail.split('@')[1];
            const allowed = await database
              .prepare('SELECT 1 FROM verified_domain WHERE domain = ?')
              .bind(domain)
              .first();
            if (!allowed)
              return { action: 'reject', detail: 'This email domain is not verified', status: 403 };
            return { action: 'create' };
          },
        },
        projection: {
          roles: {
            map: ({ source }) => [source.displayName === 'Admins' ? 'admin' : 'member'],
            exists: ({ role }) => role === 'admin' || role === 'member',
          },
          // Return the writes; they commit in the SCIM request's batch.
          reconcileUser(state, { database, now }) {
            const role = state.grants.some((grant) => grant.role === 'admin') ? 'admin' : 'member';
            return [
              database
                .prepare(
                  `INSERT INTO app_membership (provisioning_domain_id, user_id, role, active, updated_at)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT (provisioning_domain_id, user_id)
                   DO UPDATE SET role = excluded.role, active = excluded.active, updated_at = excluded.updated_at`,
                )
                .bind(
                  state.provisioningDomainId,
                  state.userId,
                  role,
                  state.active ? 1 : 0,
                  now.toISOString(),
                ),
            ];
          },
        },
      }),
    ],
  });
}
```

`provisioningDomainId` is your tenant: a company, an organization, a workspace. Every connection belongs to exactly one, and the projection hook is called once per tenant a change affects.

### 3. Create a connection and rotate its token

Connection management is **server-only**: the plugin registers these as Better Auth server endpoints with no HTTP route, so you call them from your own code, behind your own authorization (an admin page, a CLI, a job).

```ts
const auth = createAuth(env, baseURL);
const scopes = ['scim.users.read', 'scim.users.write', 'scim.groups.read', 'scim.groups.write'] as const;

// Create the tenant's connection. The token is returned once; show it to the administrator and discard it.
const { connection, credential, token } = await auth.api.createSCIMManagedConnection({
  body: {
    creationRequestId: crypto.randomUUID(),
    provisioningDomainId: 'tenant-42',
    actorId: adminUserId,
    scopes,
    expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
  },
});

// Rotate: issue a second token. Both work until the old one is revoked or expires.
const rotated = await auth.api.rotateSCIMManagedCredential({
  body: {
    connectionId: connection.connectionId,
    provisioningDomainId: 'tenant-42',
    actorId: adminUserId,
    scopes,
    expiresAt,
  },
});

// Once the identity provider uses the new token, revoke the old one. It stops working at once.
await auth.api.revokeSCIMManagedCredential({
  body: {
    connectionId: connection.connectionId,
    provisioningDomainId: 'tenant-42',
    credentialId: credential.credentialId,
    actorId: adminUserId,
  },
});
```

`listSCIMManagedConnections`, `getSCIMManagedConnection`, `listSCIMManagedConnectionEvents` (the audit trail) and `decommissionSCIMManagedConnection` complete the set.

### 4. Point the identity provider at it

The SCIM base URL is Better Auth's base path plus `/scim/v2`, for example `https://app.example.com/api/auth/scim/v2`, with the connection's token as the bearer token.

## What it serves

| Endpoint                                                                       | Methods                                                               |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `/scim/v2/Users`                                                               | `POST`, `GET` (filter, pagination, `attributes`/`excludedAttributes`) |
| `/scim/v2/Users/{id}`                                                          | `GET`, `PUT`, `PATCH`, `DELETE`                                       |
| `/scim/v2/Groups`                                                              | `POST`, `GET`                                                         |
| `/scim/v2/Groups/{id}`                                                         | `GET`, `PUT`, `PATCH` (incremental membership), `DELETE`              |
| `/scim/v2/ServiceProviderConfig`, `/scim/v2/ResourceTypes`, `/scim/v2/Schemas` | `GET`                                                                 |

- **Filters:** `eq`, `ne`, `co`, `sw`, `ew`, `pr`, `and`, `or`, `not (...)` and parentheses, on `id`, `userName`, `externalId`, `displayName`, `emails.value` and `emails[type eq "work"].value` for Users, and `id`, `displayName`, `externalId` for Groups. `userName`, `displayName` and emails compare case-insensitively.
- **PATCH:** paths, value filters (`emails[type eq "work"].value`, `members[value eq "..."]`), pathless operations, and Microsoft Entra's request forms: capitalized ops, string booleans, the flat Enterprise User keys and, with `compatibility.microsoftEntra.acceptLegacyGroupSchema`, the classic Group schema marker. Okta's PUT and PATCH flows are covered by its recorded test fixtures.
- **Not supported**, and advertised as such: bulk, sorting, ETags, password changes, `/Me`.
- **Deactivation and deletion:** `active: false` or `DELETE` never deletes the Better Auth user. When a user has no active SCIM source left, its sessions are deleted in the same batch, and `identity.reconcileUser` and `projection.reconcileUser` get the new state.

## Hooks

| Hook                                                        | When                                                                       | Returns                                                                                                                                      |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity.resolveUser(input, { database })`                 | Before a new SCIM User is created                                          | `{ action: 'create' }`, `{ action: 'link', userId, profile: 'manage' \| 'preserve' }`, or `{ action: 'reject', detail, status?, scimType? }` |
| `identity.reconcileUser(state, { database, now })`          | After any change to the user's SCIM Users                                  | Statements for the batch                                                                                                                     |
| `projection.roles.map(input, { database })` / `exists(...)` | For each Group membership of an active SCIM User                           | Role names / whether a role exists                                                                                                           |
| `projection.reconcileUser(state, { database, now })`        | After any change to the user's SCIM Users or Group memberships in a tenant | Statements for the batch                                                                                                                     |

`database` is read-only: prepare statements, read with `first`/`all`/`raw`, and return the writes. Never run a write from a hook; it would commit outside the request's batch. Statements run after the plugin's own writes, in the order returned. A hook that throws, or a returned statement that fails, rolls the whole request back.

`resolveUser` must never link on an unverified email match. A SCIM User re-created with the external id of a deleted one is relinked to the same Better Auth user without calling `resolveUser`.

## Differences from `@better-auth/scim`

- Takes the `D1Database` binding (`database`) and writes with SQL, not through Better Auth's adapter. Better Auth users are inserted with Better Auth's id generator and configured field names; Better Auth's `databaseHooks` do not run for them (`user.validateUserInfo` does, with `method: 'scim'`).
- Hooks return statements instead of writing through a transaction adapter, and `resolveUser` can `reject`.
- The filter grammar is extended (upstream accepts `eq` joined by `and`).
- Requests are idempotent at the batch level: a PATCH that changes nothing writes nothing.
- With Better Auth `secondaryStorage`, deleted sessions are removed from it after the batch commits; cached sessions are not refreshed after a profile change.
- `acquireActiveSCIMUserLink` (from `@leed-ai/better-auth-scim-d1/active-user-link`) returns statements for your own batch instead of acting inside a transaction.

## Limits

- 100 resources per page, 1,000 direct members per Group, 10 expressions per filter.
- Every statement the plugin builds stays within D1's per-statement limits: at most 100 bound parameters and 100 KB. A statement that acts on a list of rows (Group members, role grants, subject revisions, reads by id) binds the list as one JSON array read with `json_each`, so its parameter count does not grow with the list, and splits a list longer than 64 KB of JSON across several statements in the same batch. The test suite fails any statement over either limit, since the SQLite in local `workerd` enforces neither.
- A Group change that affects many users sends their projection statements in one batch; keep hook statements set-based. Connection decommissioning and `reconcileSCIMProjection` work in pages of 50 users, one batch per page.

## Packages

| Path                                                           | What it is                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [`packages/better-auth-scim-d1`](packages/better-auth-scim-d1) | `@leed-ai/better-auth-scim-d1`, the published plugin.                                                                     |
| [`examples/workers`](examples/workers)                         | The example above as a Worker with a D1 binding, the target for vendor SCIM validators. Built in CI, never deployed here. |

Running Okta's SCIM test suite and Microsoft's SCIM Validator against the example is described in [docs/VALIDATION.md](docs/VALIDATION.md).

## Upstream and license

MIT, see [LICENSE](LICENSE). This project is derived from `@better-auth/scim` 1.7.30, also MIT; [NOTICE](NOTICE) carries its copyright notice and [UPSTREAM.md](UPSTREAM.md) records the exact source and how new upstream releases are tracked.

## Development

```bash
bun install
bun run verify      # format, lint and type-check (Vite+), test and build every package, repository policy checks
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the layout, the rules the checks enforce, and how releases work. Report security problems privately; see [SECURITY.md](SECURITY.md).
