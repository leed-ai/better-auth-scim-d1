-- The example application's own state: one membership per provisioning domain and Better Auth user,
-- written only by the SCIM projection hook, in the same batch as the SCIM change it reflects.
CREATE TABLE app_membership (provisioning_domain_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE, role TEXT NOT NULL, active INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (provisioning_domain_id, user_id));
