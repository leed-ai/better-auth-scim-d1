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
  test: nodeTest(),
});
