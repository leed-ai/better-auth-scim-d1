// SPDX-License-Identifier: MIT
import { nodeTest, workersTestPlugin } from '@leed-ai/better-auth-scim-d1-repo-tools/vite-presets';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  plugins: [workersTestPlugin('./wrangler.jsonc')],
  test: nodeTest(),
});
