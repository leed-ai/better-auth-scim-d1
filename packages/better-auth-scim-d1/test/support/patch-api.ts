// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-user-patch.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { createPatchFixture, SCIM_PATCH_SCHEMA, SCIM_USER_SCHEMA } from './patch-fixture.ts';

type Operation = { op: string; path?: string; value?: unknown };

/** The PATCH fixture with `auth.api` shortcuts: create, patch and get a User as upstream's tests call them. */
export async function createPatchAPIFixture() {
  const fixture = await createPatchFixture();
  const { api, headers } = fixture;
  return {
    ...fixture,
    createUserByAPI: async (body: Record<string, unknown> & { userName: string }) => {
      return await api.createSCIMUser({ body: { schemas: [SCIM_USER_SCHEMA], ...body }, headers });
    },
    patchUserByAPI: async (userId: string, operations: readonly Operation[]) => {
      return await api.patchSCIMUser({
        params: { userId },
        body: { schemas: [SCIM_PATCH_SCHEMA], Operations: [...operations] },
        headers,
      });
    },
    getUserByAPI: async (userId: string) => {
      return await api.getSCIMUser({ params: { userId }, headers });
    },
  };
}
