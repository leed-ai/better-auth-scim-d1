# Security policy

better-auth-scim-d1 creates, links and deactivates user accounts on an identity provider's say-so, and stores the bearer credentials those providers use, so we treat security reports as the highest priority.

## Reporting a vulnerability

**Do not open a public issue.** Report privately through GitHub's private vulnerability reporting:

<https://github.com/leed-ai/better-auth-scim-d1/security/advisories/new>

Please include what you found, how to reproduce it, the affected version (or commit), and the impact you expect. A proof of concept against your own deployment is welcome; do not test against deployments you do not own.

We aim to acknowledge a report within 3 working days and to agree a disclosure date with you once a fix is ready. We credit reporters in the advisory unless you ask us not to.

## Supported versions

Until 1.0, only the latest published `0.x` release receives security fixes. `next` snapshots are for testing and are never patched.

## Scope

In scope: `@leed-ai/better-auth-scim-d1` and the example Worker's configuration. Out of scope: vulnerabilities in Better Auth itself or in upstream `@better-auth/scim` that this fork does not carry (report those to Better Auth), in Cloudflare D1, and in deployments that change the plugin's code.
