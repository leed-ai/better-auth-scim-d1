// SPDX-License-Identifier: MIT
import { type Env, handleExampleRequest } from './example.ts';

export type { Env } from './example.ts';

/** The example Worker. */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return await handleExampleRequest(request, env);
  },
} satisfies ExportedHandler<Env>;
