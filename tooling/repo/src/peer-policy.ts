// SPDX-License-Identifier: MIT

/**
 * The libraries the published package takes as peer dependencies, with the supported caret range
 * each must be declared by. better-auth's floor is the release the plugin is forked from and tested
 * against (UPSTREAM.md); @better-auth/core, @better-auth/utils and better-call are the versions that
 * release depends on, so the host's Better Auth and the plugin share one copy of each. Raising a
 * floor or a major is a one-line change here.
 */
export const PEER_POLICY: Readonly<Record<string, string>> = {
  '@better-auth/core': '^1.7.30',
  '@better-auth/utils': '^0.5.2',
  'better-auth': '^1.7.30',
  'better-call': '^1.4.6',
};

/** The names of the policy peers. */
export const PEER_NAMES: readonly string[] = Object.keys(PEER_POLICY);
