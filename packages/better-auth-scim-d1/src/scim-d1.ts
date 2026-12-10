// SPDX-License-Identifier: MIT
import type { BetterAuthPlugin } from 'better-auth';

import { resolveSCIMD1TableNames, type SCIMD1TableNames } from './tables.ts';

/** Options for {@link scimD1}. */
export type ScimD1Options = {
  /** The D1 database that holds the plugin's tables and Better Auth's users. */
  readonly database: D1Database;
  /** Table names, when the plugin's tables were created with custom names (see `generateSCIMD1Migration`). */
  readonly tables?: Partial<SCIMD1TableNames>;
};

/** The id the plugin registers under in Better Auth's plugin list. */
export const SCIM_D1_PLUGIN_ID = 'scim-d1';

/**
 * SCIM 2.0 provisioning for Better Auth on Cloudflare D1. Pre-release: the plugin registers under its
 * id, validates its options and resolves its table names, and serves no SCIM endpoints yet.
 */
export function scimD1(options: ScimD1Options) {
  resolveSCIMD1TableNames(options.tables);
  return { id: SCIM_D1_PLUGIN_ID, options } satisfies BetterAuthPlugin;
}
