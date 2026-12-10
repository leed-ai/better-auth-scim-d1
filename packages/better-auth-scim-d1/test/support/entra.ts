// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-entra-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { expect } from 'vite-plus/test';

import { createTestAuth } from './auth.ts';
import { scimInit, SCIM_PATCH_SCHEMA, SCIM_USER_SCHEMA } from './scim-http.ts';

export const ENTRA_TOKEN = 'entra-token';
export const SCIM_GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';

/** A JSON object from a response, read without asserting its shape. */
export type JSONObject = Record<string, unknown>;

async function readObject(response: Response): Promise<JSONObject> {
  const body: unknown = await response.json();
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? Object.fromEntries(Object.entries(body))
    : {};
}

/** One `workforce` connection authenticated by {@link ENTRA_TOKEN}, as Entra's provisioning app uses it. */
export async function createEntraInstance() {
  const instance = await createTestAuth({
    connections: [
      { id: 'workforce', credentials: [{ type: 'bearer', id: ENTRA_TOKEN, token: ENTRA_TOKEN }] },
    ],
    identity: { resolveUser: () => ({ action: 'create' }) },
  });
  const send = async (method: string, path: string, body?: unknown) =>
    await instance.request(`/scim/v2${path}`, scimInit({ method, token: ENTRA_TOKEN, body }));
  const sendJSON = async (method: string, path: string, body?: unknown) => {
    const response = await send(method, path, body);
    return { status: response.status, body: await readObject(response) };
  };
  const createUser = async (body: JSONObject): Promise<JSONObject> => {
    const created = await sendJSON('POST', '/Users', { schemas: [SCIM_USER_SCHEMA], ...body });
    expect(created).toMatchObject({ status: 201 });
    return created.body;
  };
  const createGroup = async (body: JSONObject): Promise<JSONObject> => {
    const created = await sendJSON('POST', '/Groups', { schemas: [SCIM_GROUP_SCHEMA], ...body });
    expect(created).toMatchObject({ status: 201 });
    return created.body;
  };
  const patchUser = async (id: unknown, operations: readonly unknown[]) =>
    await sendJSON('PATCH', `/Users/${encodeURIComponent(String(id))}`, {
      schemas: [SCIM_PATCH_SCHEMA],
      Operations: operations,
    });
  return { ...instance, send, sendJSON, createUser, createGroup, patchUser };
}
