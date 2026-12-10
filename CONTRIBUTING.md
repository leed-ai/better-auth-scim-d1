# Contributing to better-auth-scim-d1

Thanks for helping. This plugin decides who can sign in to people's applications, so the bar is correctness first: every change comes with tests, and storage tests run against a real D1 database inside workerd.

## Setup

You need [Bun](https://bun.sh) (the version in `package.json` → `packageManager`) and Node.js 24 (`.node-version`).

```bash
bun install
bun run verify        # check, test and build every package, then the repository policy checks
```

## Layout

| Path                           | What it is                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `packages/better-auth-scim-d1` | The published package, `@leed-ai/better-auth-scim-d1`.                                               |
| `examples/workers`             | A Worker with a D1 binding, the target for vendor SCIM validators. Built in CI, never deployed here. |
| `tooling/repo`                 | Repository checks, upstream tracking and release scripts. Private.                                   |

## Everyday commands

| Command                | What it does                                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `bunx vp check`        | Format check (Oxfmt), lint (Oxlint, type-aware) and type check, over the whole repository. `bunx vp check --fix` fixes what it can. |
| `bun run policy`       | Dependency policy, SPDX header and workflow policy checks.                                                                          |
| `bunx turbo run test`  | Every package's tests. Add `--filter=@leed-ai/better-auth-scim-d1` for one package, or `--affected` for what your branch touches.   |
| `bunx turbo run build` | The library build (tsdown via `vp pack`) and the example Worker (`wrangler deploy --dry-run`).                                      |
| `bun run upstream`     | Compares npm's latest `@better-auth/scim` with the version in `UPSTREAM.md`; opens nothing.                                         |

## Rules the checks enforce

- **Peers, not dependencies.** `better-auth` (`^1.7.30`, the forked release) is a peer dependency declared by its policy range, also listed as a dev dependency so tests run against the latest. Nothing in the repository is pinned to an exact version. `tooling/repo/src/peer-policy.ts` holds the range.
- **Named exports, no barrels.** No default exports (except tool configs and the example Worker's entry), no `index.ts` that only re-exports.
- **Small files.** 300 lines at most.
- **SPDX headers.** Every source file starts with `// SPDX-License-Identifier: MIT`.
- **Upstream provenance.** `UPSTREAM.md`, both `NOTICE` files and the `better-auth` peer floor name the same upstream version; a test holds them together.

## Tests

- Unit and property tests (fast-check) sit in each package's `test/` directory.
- Code that touches D1 runs its tests in workerd through `@cloudflare/vitest-plugin`, against a real local D1 database.
- Local D1 does not enforce Cloudflare's per-statement limits, so every package test runs under a harness (`packages/better-auth-scim-d1/test/support/d1-limits.ts`) that fails any statement with more than 100 bound parameters or over 100 KB. Bind a list as one JSON array with `prepareChunked` from `src/d1-limits.ts` rather than one parameter per value.
- Code ported from `@better-auth/scim` brings its upstream tests with it, adapted to D1.

## Pull requests

1. Branch from `main`.
2. Add a changeset for any change to the published package: `bun run changeset`.
3. Make sure `bun run verify` passes.
4. Open the PR; fill in the template.

CI runs `check`, `test` and CodeQL on every PR, forks included. No job that holds a secret runs for a pull request.

## Releases

Every merge to `main` updates the Changesets release PR and publishes the package under the `next` dist-tag. After the release PR is merged, a maintainer runs the `release` workflow by hand to publish under `latest`. Both publish through npm trusted publishing (OIDC), with provenance and no npm token; publishing is off until the repository's `NPM_PUBLISHING` variable is `true`. [docs/RELEASING.md](docs/RELEASING.md) has the details and the one-time setup.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
