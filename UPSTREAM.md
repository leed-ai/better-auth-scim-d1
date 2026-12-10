# Upstream

`@leed-ai/better-auth-scim-d1` is a fork of Better Auth's SCIM plugin, `@better-auth/scim`. It keeps the upstream protocol layer (parsing, filters, PATCH, schemas, discovery, errors, identity-provider compatibility) and replaces the persistence layer so that each request commits in one atomic D1 batch.

## Forked from

| Field      | Value                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------ |
| Package    | `@better-auth/scim`                                                                        |
| Version    | `1.7.30`                                                                                   |
| Repository | <https://github.com/better-auth/better-auth>                                               |
| Path       | `packages/scim`                                                                            |
| Tag        | `v1.7.30`                                                                                  |
| Commit     | `a2f7093025adb15689206910923ccbf8850c2d26`                                                 |
| Source     | <https://github.com/better-auth/better-auth/tree/v1.7.30/packages/scim>                    |
| License    | MIT, Copyright (c) 2024 - present, Bereket Engida (the full notice is in [NOTICE](NOTICE)) |

The `better-auth` peer range starts at the forked version (`^1.7.30`); `tooling/repo/src/peer-policy.ts` holds it, and a test keeps it equal to the version above.

## Tracking new releases

The `upstream` workflow (`.github/workflows/upstream.yml`) runs daily. When npm's `latest` `@better-auth/scim` is newer than the version above, it opens one issue for that release, linking the source diff and the changelog. `bun run upstream` runs the same comparison locally without opening anything.

## Taking in an upstream release

1. Read the diff of `packages/scim` between the recorded tag and the new one, and port what applies: protocol fixes, new filter or PATCH forms, identity-provider compatibility. Persistence changes do not port directly; re-express them in the batch model.
2. Update the table above (version, tag, commit, source URL), the version in both `NOTICE` files (the repository root and `packages/better-auth-scim-d1`), and the `better-auth` floor in `tooling/repo/src/peer-policy.ts` and every `package.json` that declares it.
3. Add a changeset describing what changed for users, and close the upstream issue.

If nothing in a release applies, still record its version, so the next check compares against it.
