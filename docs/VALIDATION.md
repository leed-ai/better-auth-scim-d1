# Validating with Okta and Microsoft

Okta's SCIM test suite and Microsoft's SCIM Validator test a SCIM service over the internet, so they need a public HTTPS URL. This repository never deploys anything; instead, run the [example Worker](../examples/workers) locally with `wrangler dev` and expose it through a tunnel for the length of the test run.

The automated tests already replay both vendors' requests: Okta's SPEC and CRUD test steps, Microsoft's SCIM Validator payload and Entra's documented PATCH forms are fixtures in `packages/better-auth-scim-d1/test/fixtures`, run against a real local D1 on every pull request. The steps below run the vendors' own tools against a live endpoint, which the automated tests cannot.

## 1. Start the example

```bash
cd examples/workers
cat > .dev.vars <<'VARS'
BETTER_AUTH_SECRET=<32 or more random characters>
SCIM_CREDENTIAL_HASH_SECRET=<32 or more random characters>
ADMIN_TOKEN=<16 or more random characters>
VARS
bun install
bun run dev
```

`bun run dev` applies the migrations to a fresh local D1 database and serves the Worker on `http://localhost:8787`. To start again from an empty database, delete `.wrangler/state` and run it again.

## 2. Open a tunnel

In a second terminal, with [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) installed:

```bash
cloudflared tunnel --url http://localhost:8787
```

It prints a temporary `https://<random>.trycloudflare.com` URL. Add it to `.dev.vars` as `BETTER_AUTH_URL=https://<random>.trycloudflare.com` and restart `bun run dev`, so the `meta.location` URLs the endpoints return use the public origin. Check the tunnel with `curl https://<random>.trycloudflare.com/health`.

Any tunnel that forwards HTTPS to `localhost:8787` works the same way.

## 3. Create a SCIM connection

```bash
export BASE=https://<random>.trycloudflare.com
curl -s -X POST "$BASE/admin/scim/connections" \
  -H "authorization: Bearer <ADMIN_TOKEN>" \
  -H 'content-type: application/json' \
  -d '{"provisioningDomainId":"validator"}'
```

The response contains `token`, shown only this once. The SCIM base URL is `$BASE/api/auth/scim/v2`. Use one connection per validator run, so each starts from an empty tenant.

## 4. Microsoft SCIM Validator

1. Open [scimvalidator.microsoft.com](https://scimvalidator.microsoft.com).
2. Enter the **Tenant URL** `https://<random>.trycloudflare.com/api/auth/scim/v2` and the **Secret token** from step 3.
3. Choose the default attribute mappings, or download them, remove attributes the example does not store, and upload them again.
4. Run the tests. User and Group creation, update (including Entra's PATCH forms), filtering by `userName`, `externalId` and `displayName`, deactivation and deletion should all pass.

The example enables `compatibility.microsoftEntra.acceptLegacyGroupSchema`, so the classic Entra Group schema marker is accepted on `POST /Groups`.

## 5. Okta

### Okta SCIM 2.0 spec test

1. Download the SCIM 2.0 spec test file from Okta's guide [Test your SCIM API](https://developer.okta.com/docs/guides/scim-provisioning-integration-test/main/) ("Configure and run tests").
2. Import it into the API-testing service the guide names, and set the test's variables: the SCIM base URL `https://<random>.trycloudflare.com/api/auth/scim/v2`, and the Authorization header `Bearer <token>`.
3. The suite expects at least one User to exist before it starts. Create one first:

   ```bash
   curl -s -X POST "$BASE/api/auth/scim/v2/Users" \
     -H "authorization: Bearer <token>" -H 'content-type: application/scim+json' \
     -d '{"schemas":["urn:ietf:params:scim:schemas:core:2.0:User"],"userName":"seed.user@example.com","name":{"givenName":"Seed","familyName":"User"},"emails":[{"value":"seed.user@example.com","type":"work","primary":true}],"active":true}'
   ```

4. Run the suite. Every step should pass.

### Okta CRUD test from an Okta org

1. In an Okta developer org, create an app integration with SCIM provisioning (header authentication), set the **SCIM connector base URL** to `https://<random>.trycloudflare.com/api/auth/scim/v2`, **Unique identifier field for users** to `userName`, and the **Authorization** header to `Bearer <token>`.
2. Enable **Push New Users**, **Push Profile Updates**, **Push Groups** and **Deactivate Users**.
3. Assign a user and push a group, change the user's profile, unassign them, and check each change with `GET $BASE/api/auth/scim/v2/Users?filter=userName eq "<user>"` and in the example's `app_membership` table:

   ```bash
   wrangler d1 execute DB --local --command 'SELECT * FROM app_membership'
   ```

## 6. Clean up

Stop `cloudflared` (its URL stops working) and `wrangler dev`. Revoke the token if you keep the database:

```bash
curl -s -X POST "$BASE/admin/scim/revoke" -H "authorization: Bearer <ADMIN_TOKEN>" -H 'content-type: application/json' \
  -d '{"provisioningDomainId":"validator","connectionId":"<connectionId>","credentialId":"<credentialId>"}'
```
