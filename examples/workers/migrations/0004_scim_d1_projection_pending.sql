-- SCIM 2.0 provisioning for Better Auth on Cloudflare D1 (@leed-ai/better-auth-scim-d1).
-- Pending projection work for requests that touch many users. Apply after 0001_scim_d1.
CREATE TABLE "scim_projection_pending" (provisioning_domain_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE, created_at TEXT NOT NULL, lease_id TEXT, lease_expires_at TEXT, PRIMARY KEY (provisioning_domain_id, user_id));
CREATE INDEX "scim_projection_pending_lease" ON "scim_projection_pending" (lease_id);
