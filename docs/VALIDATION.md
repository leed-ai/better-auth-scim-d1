# Validating against identity providers

The automated tests replay both vendors' requests: Okta's SPEC and CRUD test steps, Microsoft's SCIM Validator payload and Entra's documented PATCH forms are fixtures in `packages/better-auth-scim-d1/test/fixtures`, run against a real local D1 database on every pull request. CI also runs an open-source conformance tester against the example Worker (below). The vendors' own tools test a live HTTPS endpoint, which the automated runs cannot. This repository never deploys anything: run the [example Worker](../examples/workers) locally with `wrangler dev` and expose it through a tunnel for the length of the run.

## 1. Automated conformance (runs in CI)

```bash
cd examples/workers
bun run test:conformance:local
```

It starts the example Worker on a free port with a fresh local D1 database, creates a managed connection, and runs [scim2-tester](https://scim2-tester.readthedocs.io) through [scim2-cli](https://scim2-cli.readthedocs.io) (`uvx --from scim2-cli==0.8.0 scim2 ... test`). It needs [uv](https://docs.astral.sh/uv/getting-started/installation/) and Bun, and nothing else. It fails on any tester error except the documented deviations, which it prints with their reasons:

- Removing `displayName` or `name` leaves a derived value: `displayName` falls back to `name.formatted`, then the primary email, and `name.formatted` to `displayName`, then the email. The Better Auth user always has a name.
- Removing `active` leaves the User active. A User without `active` is active, as Okta and Entra expect.
- The tester searches at the root (`POST /.search`), which answers 501. `POST /Users/.search` and `POST /Groups/.search` are supported. The tester skips those checks.

Better Auth users need an email, so the plugin refuses a User whose `userName` is not an email and who has no email. scim2-tester fills only required attributes, so the script hands it the server's schemas with `emails` marked required. Removing `emails` then answers `invalidValue` rather than the `mutability` the tester expects for a required attribute; the tester reports that as a deviation, not an error. `SCIM_CONFORMANCE_REPORT=<path>` writes the tester's JSON Lines report. CI keeps it as the `scim-conformance-report` artifact.

## 2. Serve the example for a vendor tool

```bash
cd examples/workers
bun install
bun run validate:serve
```

`validate:serve` writes `.dev.vars` with random secrets if it does not exist and applies the migrations to the local D1 database in `.wrangler/state`. It starts `wrangler dev` (on port 8787, or a free port if that is taken), creates a managed SCIM connection, and prints:

- the SCIM base URL and the bearer token (shown only this once), with the connection and credential ids;
- if [`cloudflared`](https://github.com/cloudflare/cloudflared/releases) is on `PATH`, a quick tunnel (`cloudflared tunnel --url`) and its public `https://<random>.trycloudflare.com` URL. The Worker serves `meta.location` from that URL. Without `cloudflared` it prints how to install the official binary: no root needed, a download into any directory on `PATH`.

It runs until Ctrl-C, then stops the Worker and the tunnel. Settings, all optional:

| Variable                     | Effect                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `PROVISIONING_DOMAIN=<name>` | The tenant the connection is created for. Defaults to a fresh `validator-<timestamp>`.      |
| `SCIM_CAPTURE_DIR=<dir>`     | Capture mode: every SCIM request and response is written to `<dir>` as a JSON file (see 5). |
| `PORT=<n>`                   | The local port, when it is free.                                                            |
| `PUBLIC_URL=https://...`     | The public origin of a tunnel you opened yourself to `PORT`.                                |
| `NO_TUNNEL=1`                | Do not open a tunnel even when `cloudflared` is installed.                                  |

Use a new provisioning domain for each vendor run, so each starts from an empty tenant. To start from an empty database, stop the script and delete `examples/workers/.wrangler/state`. Check the tunnel with `curl https://<random>.trycloudflare.com/health`.

## 3. Microsoft SCIM Validator

1. Run `bun run validate:serve` with `cloudflared` installed and note the public SCIM base URL and token.
2. Open [scimvalidator.microsoft.com](https://scimvalidator.microsoft.com) and sign in with a Microsoft account.
3. Choose **Discover my schema**. Enter the **Endpoint URL** `https://<random>.trycloudflare.com/api/auth/scim/v2` and the **Secret token**, and select **Get schema**.
4. Keep the default attribute mappings. If the validator offers attributes the example does not store, clear them, so every remaining one is a User attribute from the Enterprise User or core schema.
5. Select **Test schema** and wait for the run. User and Group creation, update (including Entra's PATCH forms), filtering by `userName`, `externalId` and `displayName`, deactivation and deletion should all pass. Download the results (**Download results**) and keep them with the run.

The example enables `compatibility.microsoftEntra.acceptLegacyGroupSchema`, so the classic Entra Group schema marker is accepted on `POST /Groups`.

## 4. Okta

### SCIM 2.0 spec test

1. Run `PROVISIONING_DOMAIN=okta-spec bun run validate:serve` with `cloudflared` installed.
2. Download the SCIM 2.0 spec test collection from Okta's guide [Test your SCIM API](https://developer.okta.com/docs/guides/scim-provisioning-integration-test/main/) ("Configure and run tests"), import it into the API-testing tool the guide names, and set its variables: the SCIM base URL `https://<random>.trycloudflare.com/api/auth/scim/v2`, and the Authorization header `Bearer <token>`.
3. The suite expects one User to exist before it starts. Create one:

   ```bash
   export BASE=https://<random>.trycloudflare.com/api/auth/scim/v2 TOKEN=<token>
   curl -s -X POST "$BASE/Users" -H "authorization: Bearer $TOKEN" -H 'content-type: application/scim+json' \
     -d '{"schemas":["urn:ietf:params:scim:schemas:core:2.0:User"],"userName":"seed.user@example.com","name":{"givenName":"Seed","familyName":"User"},"emails":[{"value":"seed.user@example.com","type":"work","primary":true}],"active":true}'
   ```

4. Run the whole collection. Every step should pass.

### CRUD test from an Okta org

1. Run `PROVISIONING_DOMAIN=okta-crud bun run validate:serve` with `cloudflared` installed.
2. In an Okta developer org, create an app integration with SCIM provisioning (SAML or SWA, then **Provisioning → SCIM**). Set **SCIM connector base URL** to `https://<random>.trycloudflare.com/api/auth/scim/v2`, **Unique identifier field for users** to `userName`, **Supported provisioning actions** to push new users, profile updates and groups, and **Authentication Mode** to **HTTP Header** with `Bearer <token>`. **Test Connector Configuration** should pass.
3. Under **Provisioning → To App**, enable **Create Users**, **Update User Attributes** and **Deactivate Users**.
4. Assign a user, push a group with **Push Groups**, change the user's profile, then unassign the user. Check each step with `GET $BASE/Users?filter=userName eq "<user>"` and in the example's own table:

   ```bash
   cd examples/workers && bunx wrangler d1 execute DB --local --command 'SELECT * FROM app_membership'
   ```

## 5. Capture Entra provisioning traffic as fixtures

Real Entra traffic is the best regression test for Entra's request shapes. Capture mode records it so it can become a fixture.

1. Start the example with capture on, `cloudflared` installed:

   ```bash
   cd examples/workers
   PROVISIONING_DOMAIN=entra-capture SCIM_CAPTURE_DIR=captures/entra bun run validate:serve
   ```

   The Worker cannot write to your disk, so the script runs a receiver on `127.0.0.1` and points the Worker's `SCIM_CAPTURE_URL` at it. Each exchange lands in `captures/entra/00001-POST-Users.json` and so on: method, path, decoded query, headers without `Authorization` or cookies, the body, and the response's status, headers and body. `captures/` holds real personal data until it is redacted. It is git-ignored; delete it when done.

2. In the [Microsoft Entra admin center](https://entra.microsoft.com), go to **Enterprise applications → New application → Create your own application**, name it, and choose **Integrate any other application you don't find in the gallery (Non-gallery)**.
3. In the application, open **Provisioning**, set **Provisioning Mode** to **Automatic**. Under **Admin Credentials**, set **Tenant URL** to `https://<random>.trycloudflare.com/api/auth/scim/v2` and **Secret Token** to the printed token, then **Test Connection** and **Save**.
4. Under **Users and groups**, assign a test user and a test group with a few members.
5. Back in **Provisioning**, use **Provision on demand** for the user and for the group (it runs at once; the regular cycle runs about every 40 minutes). Then change the user's attributes in Entra, remove a member from the group, unassign the user, and provision on demand after each change, so the capture holds creates, PATCHes (Entra's capitalized operations and string booleans), deactivation and group membership changes.
6. Stop the script with Ctrl-C, then turn the capture into a fixture:

   ```bash
   bun run capture:fixtures captures/entra ../../packages/better-auth-scim-d1/test/fixtures/entra-captured.ts
   ```

   It keeps only the `accept`, `content-type` and `user-agent` request headers and the `content-type` and `location` response headers. The tunnel origin becomes `https://scim.example.com`, every email becomes `user<n>@example.com`, and user names, names, display names, external ids, employee numbers, titles, addresses and phone numbers become `<kind>-<n>`. Bearer strings and token fields become `<redacted>`. The same original always maps to the same placeholder, in bodies and in filter query strings alike, so the requests still refer to each other.

7. Read the generated file line by line for anything the redaction missed (a tenant or company name in a group's display name, a custom attribute) and edit it before committing. Then add a test that replays it against a fresh test instance, in the style of `test/entra-conformance.test.ts`, and delete `captures/`.

## 6. Clean up

Ctrl-C stops `wrangler dev` and `cloudflared`; the tunnel URL stops working at once. To revoke a token while keeping the database, use the example's admin route (the `ADMIN_TOKEN` is in `examples/workers/.dev.vars`):

```bash
curl -s -X POST "http://127.0.0.1:8787/admin/scim/revoke" -H "authorization: Bearer <ADMIN_TOKEN>" -H 'content-type: application/json' \
  -d '{"provisioningDomainId":"<domain>","connectionId":"<connectionId>","credentialId":"<credentialId>"}'
```
