// SPDX-License-Identifier: MIT
import { type Env, handleExampleRequest } from './example.ts';

export type { Env } from './example.ts';

/** The example Worker. */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return await handleExampleRequest(request, env, (promise) => ctx.waitUntil(promise));
  },
} satisfies ExportedHandler<Env>;
