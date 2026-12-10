// SPDX-License-Identifier: MIT
import { nodeTest, workersTestPlugin } from '@leed-ai/better-auth-scim-d1-repo-tools/vite-presets';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  // Stand-ins for the secrets a deployment sets with `wrangler secret put`; test values only.
  plugins: [
    workersTestPlugin('./wrangler.jsonc', {
      BETTER_AUTH_SECRET: 'example-test-better-auth-secret-0123456789',
      SCIM_CREDENTIAL_HASH_SECRET: 'example-test-scim-hash-secret-0123456789',
      ADMIN_TOKEN: 'example-test-admin-token',
    }),
  ],
  test: nodeTest(),
});
