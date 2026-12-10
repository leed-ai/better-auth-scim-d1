// SPDX-License-Identifier: MIT

const EXACT_VERSION = /^=?v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** True when a dependency spec pins one exact version (e.g. `4.6.7` or `=4.6.7`) rather than a range. */
export function isExactVersion(spec: string): boolean {
  return EXACT_VERSION.test(spec.trim());
}
