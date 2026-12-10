// SPDX-License-Identifier: MIT
import {
  libraryPack,
  nodeTest,
  workersTestPlugin,
} from '@leed-ai/better-auth-scim-d1-repo-tools/vite-presets';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: libraryPack(),
  // Tests run inside workerd with a real local D1 database bound as DB (test/wrangler.jsonc).
  plugins: [workersTestPlugin('./test/wrangler.jsonc')],
  // Every test runs with the D1 limit harness (test/support/d1-limits.ts): workerd's SQLite does not
  // enforce D1's per-statement limits, so the harness fails any statement that breaks them.
  test: nodeTest({ setupFiles: ['./test/support/d1-limits-setup.ts'] }),
});
