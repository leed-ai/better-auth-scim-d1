# Changesets

Every change to the published package (`packages/better-auth-scim-d1`) needs a changeset, which records the semver bump and the line that goes into the changelog:

```bash
bun run changeset
```

Merging to `main` opens or updates the release PR and publishes the package under the `next` dist-tag (`0.x.y-next.<timestamp>`). After the release PR is merged, a maintainer runs the `release` workflow to publish the new version under `latest` (see `docs/RELEASING.md`). Changing a SCIM endpoint, a hook contract or the database schema is a breaking change.
