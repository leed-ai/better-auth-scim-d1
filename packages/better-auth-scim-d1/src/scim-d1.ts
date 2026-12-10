// SPDX-License-Identifier: MIT
import type { BetterAuthPlugin } from 'better-auth';

/** Options for {@link scimD1}. */
export type ScimD1Options = {
  /** The D1 database that holds the plugin's tables and Better Auth's users. */
  readonly database: D1Database;
};

/** The id the plugin registers under in Better Auth's plugin list. */
export const SCIM_D1_PLUGIN_ID = 'scim-d1';

/**
 * SCIM 2.0 provisioning for Better Auth on Cloudflare D1. Pre-release scaffold: the plugin
 * registers under its id and keeps its options, and serves no SCIM endpoints yet.
 */
export function scimD1(options: ScimD1Options) {
  return { id: SCIM_D1_PLUGIN_ID, options } satisfies BetterAuthPlugin;
}
