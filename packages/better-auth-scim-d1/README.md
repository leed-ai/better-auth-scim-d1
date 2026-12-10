# @leed-ai/better-auth-scim-d1

SCIM 2.0 provisioning for Better Auth on Cloudflare D1: a fork of `@better-auth/scim` that commits each SCIM request in one atomic D1 batch instead of an interactive transaction.

> **Status: pre-release, under development.** The package exports a stub `scimD1` plugin that registers with Better Auth and serves no endpoints yet.

```ts
import { scimD1 } from '@leed-ai/better-auth-scim-d1';

betterAuth({ plugins: [scimD1({ database: env.DB })] });
```

`better-auth` (`^1.7.30`) is a peer dependency. See the [repository README](https://github.com/leed-ai/better-auth-scim-d1#readme) for why the fork exists, and [NOTICE](NOTICE) for the upstream copyright notice.

## License

MIT, see [LICENSE](LICENSE).
