# @leed-ai/better-auth-scim-d1

SCIM 2.0 provisioning for Better Auth on Cloudflare D1: a fork of `@better-auth/scim` that commits each SCIM request in one atomic D1 batch instead of an interactive transaction.

> **Status: pre-release.** Published as `0.0.x`; the API may change before 0.1.0.

```ts
import { betterAuth } from 'better-auth';
import { scimD1 } from '@leed-ai/better-auth-scim-d1';

betterAuth({
  database: env.DB,
  plugins: [
    scimD1({
      database: env.DB,
      managedConnections: { credentialHashSecret: env.SCIM_CREDENTIAL_HASH_SECRET },
    }),
  ],
});
```

Apply the files in [`migrations/`](migrations) in order after Better Auth's tables (`0001_scim_d1.sql`, then `0002_scim_d1_projection_pending.sql`), or generate them for custom table names with `generateSCIMD1Migrations` from `@leed-ai/better-auth-scim-d1/migration`.

| Entry point                                     | Exports                                                                                          |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `@leed-ai/better-auth-scim-d1`                  | `scimD1`, `countSCIMManagedCredentialKeyVersions`, the option, hook and managed connection types |
| `@leed-ai/better-auth-scim-d1/migration`        | `generateSCIMD1Migrations`, `generateSCIMD1Migration`, `generateSCIMD1MigrationStatements`       |
| `@leed-ai/better-auth-scim-d1/tables`           | `DEFAULT_SCIM_D1_TABLE_NAMES`, `SCIMD1TableNames`                                                |
| `@leed-ai/better-auth-scim-d1/active-user-link` | `acquireActiveSCIMUserLink`, `isSCIMActiveUserLinkConflict`                                      |
| `@leed-ai/better-auth-scim-d1/migrations/*.sql` | the schema, one file per change                                                                  |

`better-auth` (`^1.7.30`) is a peer dependency. The [repository README](https://github.com/leed-ai/better-auth-scim-d1#readme) has the full example (Workers, D1, a managed connection, token rotation, a projection hook), the hook contracts and the differences from upstream; [NOTICE](NOTICE) carries the upstream copyright notice.

## License

MIT, see [LICENSE](LICENSE).
