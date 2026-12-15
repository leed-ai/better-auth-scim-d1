# better-auth-scim-d1

SCIM 2.0 provisioning for [Better Auth](https://www.better-auth.com) on [Cloudflare D1](https://developers.cloudflare.com/d1/). Identity providers such as Okta and Microsoft Entra ID create, update, deactivate and delete users and groups in your application through standard SCIM endpoints, and every change commits atomically in D1.

> **Status: pre-release.** The plugin is feature-complete against the design below, tested on D1 and published to npm as `0.0.x`; the API may still change before 0.1.0.

## Why it exists

Better Auth ships a SCIM plugin, [`@better-auth/scim`](https://www.npmjs.com/package/@better-auth/scim). It needs a database with **interactive transactions**: it reads, decides and writes inside one transaction callback, and refuses to run on a database without them (`SCIM_REQUIRES_NATIVE_TRANSACTIONS`).

D1 has no interactive transactions. It has **atomic batches**: a list of statements that commit together or not at all. This fork keeps the upstream protocol layer and redesigns its storage around that model:

- **One atomic batch per request.** Each request reads everything it needs, decides, then commits all of its writes in a single `D1Database.batch()`. A failure leaves nothing behind.
- **Hooks contribute statements instead of writing.** Reconcile hooks get a read-only context and return prepared statements that join the request's batch, so your own changes (memberships, sessions, audit rows) commit or fail with the SCIM change.
- **Concurrency by constraints.** Unique indexes catch parallel requests for the same person, and each batch asserts that the rows it decided from are unchanged. A request that loses a race is decided again from fresh reads, and answers RFC 7644 `uniqueness` (409) when the other request took its user name or external id.

## Install

```bash
npm install @leed-ai/better-auth-scim-d1 better-auth
```

`better-auth` (`^1.7.30`) is a peer dependency, with `@better-auth/core`, `@better-auth/utils` and `better-call` at the versions Better Auth itself uses.

## Example: Better Auth on Workers with SCIM

The complete, tested version of this example is [`examples/workers`](examples/workers).

### 1. Create the tables

Apply Better Auth's tables first, then the plugin's. The plugin ships its schema as numbered migration files, one per schema change: [`migrations/0001_scim_d1.sql`](packages/better-auth-scim-d1/migrations/0001_scim_d1.sql) and [`migrations/0002_scim_d1_projection_pending.sql`](packages/better-auth-scim-d1/migrations/0002_scim_d1_projection_pending.sql). Copy them into your Worker's `migrations` directory after Better Auth's, and copy each new file a release adds, then run:

```bash
wrangler d1 migrations apply DB --local   # and --remote when you deploy
```

If you rename the plugin's tables, or Better Auth's user table is not `user`, generate the files instead:

```ts
import { generateSCIMD1Migrations } from '@leed-ai/better-auth-scim-d1/migration';

for (const { name, sql } of generateSCIMD1Migrations({
  tables: { user: 'directory_user' },
  betterAuthUser: { table: 'account_holder' },
})) {
  // write `sql` to migrations/<your next number>_<name>.sql, for each file you have not applied yet
}
```

and pass the same `tables` to the plugin.

The plugin writes Better Auth's `user` and `session` tables with SQL, so it needs their real column names. It follows Better Auth's configuration: model names, `usePlural` and each field's `fieldName` mapping (`user: { fields: { emailVerified: 'email_verified' } }`). If your columns are named differently below Better Auth, for example snake_case columns that a query-builder plugin such as Kysely's `CamelCasePlugin` maps to Better Auth's camelCase fields, tell the plugin with `betterAuthColumns`:

```ts
scimD1({
  database: env.DB,
  betterAuthColumns: 'snake_case', // emailVerified -> email_verified, userId -> user_id, ...
  // or any mapping: ({ model, field, column }) => string, called for every column, id included
});
```

`'snake_case'` converts names the way Kysely's `CamelCasePlugin` does with its default options: an underscore before each upper-case letter that does not follow another one, none before digits (`userID` becomes `user_id`, `line1Name` becomes `line1_name`). If your dialect uses other options (`underscoreBetweenUppercaseLetters`, `underscoreBeforeDigits`, `upperCase`), pass a function that matches it. The default, `'as-configured'`, uses the configured names unchanged. The plugin's own tables are not affected.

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

Each of the three takes an optional `additionalStatements`, committed in the same batch as the change, after the plugin's own writes, so your own audit row commits or rolls back with it. Pass prepared statements, or a function that gets the ids the plugin generates (`operation`, `connectionId`, `credentialId`, `provisioningDomainId`, `actorId`, `now`) and returns them:

```ts
await auth.api.rotateSCIMManagedCredential({
  body: {
    connectionId: connection.connectionId,
    provisioningDomainId: 'tenant-42',
    actorId: adminUserId,
    scopes,
    expiresAt,
    additionalStatements: ({ operation, connectionId, credentialId, actorId, now }, { database }) => [
      database
        .prepare(
          'INSERT INTO audit_log (action, connection_id, credential_id, actor_id, at) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(operation, connectionId, credentialId, actorId, now.toISOString()),
    ],
  },
});
```

A failing statement rolls the whole change back. When the plugin's own writes would have succeeded, the endpoint throws `SCIMAdditionalStatementsError` (exported, with the database error as its `cause`) and does not retry, so a constraint your statement breaks is never mistaken for a concurrent change. The function is called again if the change is decided again after a concurrent one. Revoking a credential that is already revoked writes nothing, so its statements are not committed either.

`listSCIMManagedConnections`, `getSCIMManagedConnection`, `listSCIMManagedConnectionEvents` (the audit trail) and `decommissionSCIMManagedConnection` complete the set. `reconcileSCIMProjection` replays a provisioning domain's whole projection, and `processPendingSCIMProjection` processes its pending projection work (see [Large Group changes](#large-group-changes)); both are server-only too.

### Rotating the credential hash key

Managed tokens are stored only as HMAC-SHA-256 digests. `credentialHashSecret` is one key; to be able to replace it without every tenant issuing a new token, pass a key ring instead (exactly one of the two):

```ts
managedConnections: {
  credentialHashKeys: {
    currentVersion: 2,
    keys: { '1': env.SCIM_HASH_KEY_1, '2': env.SCIM_HASH_KEY_2 }, // each at least 32 characters
  },
},
```

`credentialHashSecret: s` is the same as `credentialHashKeys: { currentVersion: 1, keys: { '1': s } }`, so moving from one to the other changes nothing stored. Properties of the ring other than `currentVersion` and `keys` are ignored, so a stored ring object can carry its own metadata.

New and rotated tokens are always digested with the current key. A presented token is checked, in constant time, with the key its digest was made with; if that is not the current key, the digest is rewritten under the current key in the same request, by an update conditional on the digest that was read, so concurrent requests are safe. A token whose digest names a key version that is not in the ring is refused and left as it is.

The key version is recorded in the existing `hash_version` column, so no migration is needed: `v1` means HMAC-SHA-256 with key version 1, which is what every digest made with `credentialHashSecret` is, and `v1:k<n>` means key version `n`. Digests made with key version 1 are still written as `v1`.

To rotate:

1. Add the new key to `keys` under the next version, leaving `currentVersion` alone, and deploy it everywhere. Every running instance must hold a key before any of them makes digests with it, or an instance without it refuses the tokens the others moved.
2. Advance `currentVersion` to the new version and deploy. From now on each token moves to the new key on its next SCIM request. While that deploy rolls out, instances still on the old `currentVersion` move digests back to the old key; that is harmless and stops once every instance runs the new configuration.
3. Watch `countSCIMManagedCredentialKeyVersions({ database: env.DB })`, which returns `{ keyVersion, credentials }` for every key version still used by an active, unexpired credential. Revoked, expired and decommissioned credentials never authenticate, so they do not hold a key.
4. Once a version no longer appears there, remove its key from `keys`. A connection whose identity provider has not called since the rotation keeps the old version until it does; revoke or rotate its token if you cannot wait.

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
- **Search:** `POST /Users/.search` and `POST /Groups/.search` take the same filter, pagination and attribute selection as `GET`.
- **Not supported**, and advertised as such: bulk, sorting, ETags, password changes, `/Me` and root-level search (`/Bulk`, `/Me` and `/.search` answer 501). An unknown path answers a SCIM 404, and a method an endpoint does not serve a SCIM 405 with `Allow`.
- **Deactivation and deletion:** `active: false` or `DELETE` never deletes the Better Auth user. When a request leaves a user with no active SCIM source (a deactivation, the deletion of its last active SCIM User, or the decommissioning of the connection it came from), its sessions are deleted in the same batch, and `identity.reconcileUser` and `projection.reconcileUser` get the new state with `deactivated: true`. Sessions are deleted only on that transition: a later request for a user who is already inactive (a profile change, a sync, a Group change) leaves the sessions they have since signed in with alone. See [Sessions on deactivation](#sessions-on-deactivation) to scope or veto the deletion.

## Hooks

| Hook                                                        | When                                                                                                                                                                                | Returns                                                                                                                                      |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `authorizeConnection(input, { database })`                  | On every authenticated SCIM request, after the token is verified and the connection resolved, before anything is read or written                                                    | Nothing or `{ action: 'allow' }`, or `{ action: 'reject', detail, status?, scimType? }` (403 unless `status` says otherwise)                 |
| `identity.resolveUser(input, { database })`                 | Before a new SCIM User is created                                                                                                                                                   | `{ action: 'create' }`, `{ action: 'link', userId, profile: 'manage' \| 'preserve' }`, or `{ action: 'reject', detail, status?, scimType? }` |
| `identity.validateUser(input, { database })`                | Before any write that changes a SCIM User: create, `PUT`, `PATCH`, reprovision                                                                                                      | Nothing to accept, or `{ action: 'reject', detail, status?, scimType? }` (400 unless `status` says otherwise)                                |
| `identity.reconcileUser(state, { database, now })`          | After any change to the user's SCIM Users                                                                                                                                           | Statements for the batch                                                                                                                     |
| `projection.roles.map(input, { database })` / `exists(...)` | For each Group membership of an active SCIM User                                                                                                                                    | Role names / whether a role exists                                                                                                           |
| `projection.reconcileUser(state, { database, now })`        | After any change to the user's SCIM Users or Group memberships in a tenant; for users past `maxInlineProjectionUsers` in a large Group change, when their pending work is processed | Statements for the batch                                                                                                                     |

A rejection's `status` is 400, 403 or 409; it defaults to 403 for `resolveUser` and `authorizeConnection` and to 400 for `validateUser`. An answer outside a hook's contract, such as an unknown `action`, a `link` without a `userId`, or a rejection with another status, answers a SCIM 500 and writes nothing.

`database` is read-only: prepare statements, read with `first`/`all`/`raw`, and return the writes. Never run a write from a hook; it would commit outside the request's batch. Statements run after the plugin's own writes, in the order returned. A hook that throws, or a returned statement that fails, rolls the whole request back.

`authorizeConnection` decides whether a tenant may use SCIM right now, without the application verifying the bearer token itself. It gets the resolved `connection` (`id`, `provisioningDomainId`), the verified `principal` (credential type, id and scopes) and the `request` (`method`, `path`, `headers`):

```ts
scimD1({
  // ...
  async authorizeConnection({ connection }, { database }) {
    const tenant = await database
      .prepare('SELECT scim_enabled FROM tenant WHERE id = ?')
      .bind(connection.provisioningDomainId)
      .first<{ scim_enabled: number }>();
    if (!tenant?.scim_enabled) return { action: 'reject', detail: 'SCIM is not available for this tenant' };
  },
});
```

Only nothing (`undefined` or `null`) or exactly `{ action: 'allow' }` lets the request through. Any other answer (`false`, `{ action: 'deny' }`, a rejection without a string `detail`, with a status other than 400, 403 or 409, or with an unknown `scimType`) is treated as a bug in the hook and answers a SCIM 500; it never lets the request through.

A refused request writes nothing: it processes no pending projection work, and a managed token's bookkeeping (its `last_used_at`, and moving its digest to the current hash key) is only written once the request is authorized. The token itself stays valid, so allowing the tenant again restores provisioning. A refused tenant's tokens therefore keep their old hash key, and `countSCIMManagedCredentialKeyVersions` keeps counting it, until the tenant is allowed again or the token is rotated.

`POST /Users/.search` and `POST /Groups/.search` are rewritten to `GET /scim/v2/Users` and `GET /scim/v2/Groups` with the search as query parameters before authentication, so the hook sees them as those `GET` requests. Discovery endpoints are not authenticated and do not call it.

`validateUser` gets the `operation` (`create`, `replace`, `patch` or `reprovision`), the connection and provisioning domain, the SCIM User id and Better Auth user id when they exist, the User as the request would leave it (`resource`) and, except on create, as it was stored (`previous`). It runs before anything is written, so a rejection leaves every table, session and hook write as it was. It accepts only nothing (`undefined` or `null`) or a rejection: unlike `authorizeConnection`, `{ action: 'allow' }` is not an answer here and answers a SCIM 500, so do not share one helper that returns it between the two hooks. A `PATCH` that changes nothing does not call it. Use it for rules on the values themselves (a name with a link in it, an email outside the tenant's verified domains); Better Auth's `user.validateUserInfo` still runs on create only, because Better Auth has no update action for it.

`resolveUser` must never link on an unverified email match. A SCIM User re-created with the external id of a deleted one is relinked to the same Better Auth user. `resolveUser` is still asked, with `relink: { userId, profile }` naming that user, so the same admission rules apply: a `reject` refuses the request and leaves the tombstone in place, and any other answer relinks (the target is fixed).

Both reconcile states carry what an application needs to create its own rows without reading the Better Auth user, which a create has not committed yet:

- `profile`: `scimUserId`, `connectionId`, `userName`, `email` (the primary email, lowercased), `name` (`givenName`, `familyName`, `formatted`), `displayName`, `externalId` and `active`, taken from the SCIM User as this request wrote it. A SCIM User the request deleted gives its last profile with `active: false`. When the request wrote none of the user's SCIM Users (a Group change, a replay), the profile is that of the SCIM User managing the Better Auth profile, else the first active one, else the first. In `projection.reconcileUser` only SCIM Users of that provisioning domain count. `profile` is absent when there is none.
- `isNewUser`: whether this request created the Better Auth user.

Both states also carry `deactivated`, true when this request moves the user from active to inactive (see [Sessions on deactivation](#sessions-on-deactivation)), and both reconcile contexts have `keepSessions()`.

Every hook context also has `afterCommit(callback)`, for work that is not SQL, such as clearing a cache or sending a notification. Callbacks run in order, only after the request's batch commits; a request that rolls back runs none. A callback that throws is logged through Better Auth's logger, the rest still run, and the SCIM response is unchanged. `resolveUser` gets `afterCommit` too; its callbacks run after the batch that creates or links the User.

### Sessions on deactivation

By default the plugin deletes every session of a user a request deactivates, across all of the user's provisioning domains. Two controls change that:

- **Own the revocation.** `identity: { revokeSessions: false }` turns the plugin's deletion off. Revoke what your model needs from a reconcile hook instead, for example only the sessions or tokens of the tenant that deactivated the person:

  ```ts
  identity: { revokeSessions: false },
  projection: {
    reconcileUser(state, { database }) {
      if (!state.deactivated) return [];
      // This tenant deactivated the person in this request: end only this tenant's sessions.
      return [
        database
          .prepare('DELETE FROM session WHERE userId = ? AND activeTenantId = ?')
          .bind(state.userId, state.provisioningDomainId),
      ];
    },
  },
  ```

  `deactivated` is true only on the request that moves the user from active to inactive (globally in `identity.reconcileUser`, in that provisioning domain in `projection.reconcileUser`), so a hook can act on exactly that transition.

- **Refuse a deactivation.** A reconcile hook that will not apply a deactivation (it keeps a tenant's last administrator, say) calls `keepSessions()` from its context. The plugin then deletes none of that user's sessions in this request; the SCIM User is still stored inactive and the identity provider gets its normal response.

  ```ts
  async reconcileUser(state, { database, keepSessions }) {
    if (state.deactivated && (await isLastAdministrator(database, state))) {
      keepSessions();
      return [];
    }
    // ...
  }
  ```

### Creating your own rows from a hook

An application with its own user and membership tables keeps them in step from `projection.reconcileUser`. In the same batch as the SCIM change it inserts its user keyed by email, records the membership with the mapped role, suspends the membership while the SCIM User is inactive, and clears a cache once the change has committed:

```ts
scimD1({
  database: env.DB,
  managedConnections: { credentialHashSecret: env.SCIM_CREDENTIAL_HASH_SECRET },
  projection: {
    roles: {
      map: ({ source }) => [source.displayName === 'Admins' ? 'admin' : 'member'],
      exists: ({ role }) => role === 'admin' || role === 'member',
    },
    reconcileUser(state, { database, now, afterCommit }) {
      // No SCIM User of this tenant is left, and the request deleted none: nothing to key on.
      if (!state.profile) return [];
      const { email, displayName } = state.profile;
      const role = state.grants.some((grant) => grant.role === 'admin') ? 'admin' : 'member';
      // Runs only once the batch below has committed; a failure is logged, never returned.
      afterCommit(async () => {
        await env.MEMBERS_CACHE.delete(`${state.provisioningDomainId}:${email}`);
      });
      return [
        // The profile comes from the request, so this works on the create that makes the user.
        database
          .prepare(
            `INSERT INTO app_user (email, display_name, created_at) VALUES (?, ?, ?)
             ON CONFLICT (email) DO UPDATE SET display_name = excluded.display_name`,
          )
          .bind(email, displayName, now.toISOString()),
        // Inactive (deactivated, or deleted in this request) suspends; grants are empty then.
        database
          .prepare(
            `INSERT INTO app_membership (tenant_id, email, role, suspended, updated_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (tenant_id, email)
             DO UPDATE SET role = excluded.role, suspended = excluded.suspended, updated_at = excluded.updated_at`,
          )
          .bind(state.provisioningDomainId, email, role, state.active ? 0 : 1, now.toISOString()),
      ];
    },
  },
});
```

`test/readme-hook-example.test.ts` runs this hook through a create, a promotion to Admins and a deactivation.

## Large Group changes

A change to a Group can affect up to 1,000 members, or every member when its `displayName` or `externalId` changes the roles it maps to. Projecting all of them in the request's batch would make that batch large, and on D1 a large batch holds the database's single writer, so other writes to the same database (other tenants', if they share it) wait behind it.

So a request reprojects at most `maxInlineProjectionUsers` Better Auth users (default 50, in user id order) in its own batch. The rest are written to the `scim_projection_pending` table in the **same** batch, so the work is recorded the moment the SCIM change commits and is never lost if the Worker stops after that. The identity provider gets its normal response. Until a pending user is processed, its grants and the rows your projection hook keeps still describe its previous Group memberships.

Pending work is processed one page (`maxInlineProjectionUsers` users) per batch, in one of two ways:

- **You schedule it.** Pass `scheduleProjection`. It is called after the request commits, whenever pending work exists for a provisioning domain. Drive the server-only `processPendingSCIMProjection` from your own background mechanism until it reports `hasMore: false`:

  ```ts
  scimD1({
    database: env.DB,
    projection,
    // Called after commit; a failure is logged and the work stays recorded.
    scheduleProjection: async ({ provisioningDomainId }) => {
      await env.PROJECTION_QUEUE.send({ provisioningDomainId });
    },
  });

  // In the consumer (a Queue handler, a Workflow step, a scheduled job):
  let result;
  do {
    result = await auth.api.processPendingSCIMProjection({ body: { provisioningDomainId } });
  } while (result.hasMore); // { provisioningDomainId, processedUsers, hasMore }
  ```

- **Later SCIM requests process it.** Without `scheduleProjection`, every authenticated SCIM request for the provisioning domain first processes one page of its pending work, if there is any. Identity providers send requests regularly (Entra ID about every 40 minutes, Okta whenever an assignment or profile changes), so the projection converges without anything else running, at the cost of one extra batch on the requests that find work waiting. A failure there is logged and never fails the request.

`processPendingSCIMProjection` is idempotent and safe to call concurrently: each call claims a page under a five-minute lease (as decommissioning does), so concurrent calls work on different users. Each page is recomputed from fresh reads, and a change committed after those reads makes the page's batch decide again. A page whose batch fails is released for the next call. Projection hooks may be called more than once for the same state, as they already may be, so they must stay idempotent.

## Differences from `@better-auth/scim`

- Takes the `D1Database` binding (`database`) and writes with SQL, not through Better Auth's adapter. Better Auth users are inserted with Better Auth's id generator and configured field names; Better Auth's `databaseHooks` do not run for them (`user.validateUserInfo` does on create, with `method: 'scim'`; `identity.validateUser` covers every write).
- Hooks return statements instead of writing through a transaction adapter, and `resolveUser` can `reject`.
- The filter grammar is extended (upstream accepts `eq` joined by `and`).
- Requests are idempotent at the batch level: a PATCH that changes nothing writes nothing.
- With Better Auth `secondaryStorage`, deleted sessions are removed from it after the batch commits; cached sessions are not refreshed after a profile change.
- `acquireActiveSCIMUserLink` (from `@leed-ai/better-auth-scim-d1/active-user-link`) returns statements for your own batch instead of acting inside a transaction.

## Limits

- 100 resources per page, 1,000 direct members per Group, 10 expressions per filter.
- Every statement the plugin builds stays within D1's per-statement limits: at most 100 bound parameters and 100 KB. A statement that acts on a list of rows (Group members, role grants, subject revisions, reads by id) binds the list as one JSON array read with `json_each`, so its parameter count does not grow with the list, and splits a list longer than 64 KB of JSON across several statements in the same batch. The test suite fails any statement over either limit, since the SQLite in local `workerd` enforces neither.
- A Group change reprojects at most `maxInlineProjectionUsers` users (50 by default) in its own batch and leaves the rest pending (see [Large Group changes](#large-group-changes)). Connection decommissioning, `reconcileSCIMProjection` and `processPendingSCIMProjection` work in pages, one batch per page.

## Packages

| Path                                                           | What it is                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [`packages/better-auth-scim-d1`](packages/better-auth-scim-d1) | `@leed-ai/better-auth-scim-d1`, the published plugin.                                                                     |
| [`examples/workers`](examples/workers)                         | The example above as a Worker with a D1 binding, the target for vendor SCIM validators. Built in CI, never deployed here. |

[docs/VALIDATION.md](docs/VALIDATION.md) describes the conformance run CI does with scim2-tester, `bun run validate:serve` for Microsoft's SCIM Validator and Okta's SCIM test suite, and capturing Entra traffic as fixtures.

## Upstream and license

MIT, see [LICENSE](LICENSE). This project is derived from `@better-auth/scim` 1.7.30, also MIT; [NOTICE](NOTICE) carries its copyright notice and [UPSTREAM.md](UPSTREAM.md) records the exact source and how new upstream releases are tracked.

## Development

```bash
bun install
bun run verify      # format, lint and type-check (Vite+), test and build every package, repository policy checks
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the layout, the rules the checks enforce, and how releases work. Report security problems privately; see [SECURITY.md](SECURITY.md).
