// SPDX-License-Identifier: MIT
// Vitest setup file: every test file in the package runs with the D1 limit harness installed.
import { installD1LimitHarness } from './d1-limits.ts';

installD1LimitHarness();
