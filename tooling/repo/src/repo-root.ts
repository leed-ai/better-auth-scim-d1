// SPDX-License-Identifier: MIT
import { resolve } from 'node:path';

/** The repository root, three directories above tooling/repo/src. */
export const REPO_ROOT: string = resolve(import.meta.dirname, '../../..');
