// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/test-utils/src/scim-lifecycle.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { expect } from 'vite-plus/test';

const MEDIA_TYPE = 'application/scim+json';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

/** Observable lifecycle boundaries for database and application-state oracles. */
export type SCIMLifecycleCheckpoint =
  | 'group-created'
  | 'failed-add-rolled-back'
  | 'member-added'
  | 'okta-member-removed'
  | 'entra-member-removed'
  | 'member-restored'
  | 'user-deactivated'
  | 'user-reactivated'
  | 'populated-user-deleted'
  | 'user-reprovisioned'
  | 'reprovisioned-member-added'
  | 'populated-group-deleted'
  | 'lifecycle-complete';

/** Input for the provider-shaped lifecycle, which only ever speaks HTTP. */
export interface SCIMLifecycleOptions {
  /** Sends an absolute URL through the app, as an HTTP client would. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  baseURL: string;
  token: string;
  testId: string;
  /** Makes one Group mutation fail in the projection, to prove it rolls back. */
  projectionFailure?: { enable: () => void; disable: () => void };
  onCheckpoint?: (checkpoint: SCIMLifecycleCheckpoint) => void | Promise<void>;
}

interface Resource {
  id: string;
  members?: { value: string; type: string; $ref: string }[];
  meta: { location: string; resourceType: string };
  [attribute: string]: unknown;
}

async function json(response: Response, status: number): Promise<Resource> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')?.split(';', 1)[0]).toBe(MEDIA_TYPE);
  return await response.json<Resource>();
}

async function error(response: Response, status: number) {
  const body = await json(response, status);
  expect(body).toMatchObject({ schemas: [ERROR_SCHEMA], status: status.toString() });
  return body;
}

async function noContent(response: Response): Promise<void> {
  expect(response.status).toBe(204);
  expect(await response.text()).toBe('');
}

/**
 * Executes one provider-shaped SCIM User and Group lifecycle exclusively over HTTP: create, list,
 * replace, unchanged PATCH, Group create, a failing then a committed member add, Okta and Entra
 * member removal, deactivation and reactivation, deletion, reprovisioning by externalId, and cleanup.
 */
export async function runSCIMLifecycle(options: SCIMLifecycleOptions) {
  const scim = `${options.baseURL.replace(/\/$/, '')}/api/auth/scim/v2`;
  const send = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const headers = new Headers({ accept: MEDIA_TYPE, authorization: `Bearer ${options.token}` });
    if (init.body !== undefined) headers.set('content-type', MEDIA_TYPE);
    return await options.fetch(`${scim}${path}`, {
      method: init.method ?? 'GET',
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  };
  const checkpoint = async (value: SCIMLifecycleCheckpoint) => await options.onCheckpoint?.(value);
  const patch = (path: string, Operations: unknown[]) =>
    send(path, { method: 'PATCH', body: { schemas: [PATCH_SCHEMA], Operations } });
  const userName = `${options.testId}.user@example.com`;
  const email = `${options.testId}.primary@example.com`;
  const userExternalId = `${options.testId}-directory-user`;
  const filter = `/Users?${new URLSearchParams({ filter: `userName eq "${userName}"` }).toString()}`;
  const userBody = (familyName: string) => ({
    schemas: [USER_SCHEMA],
    externalId: userExternalId,
    userName,
    name: { formatted: `Ada ${familyName}`, givenName: 'Ada', familyName },
    displayName: `Ada ${familyName}`,
    active: true,
    emails: [{ value: email, type: 'work', primary: true }],
  });

  const unauthorized = await options.fetch(`${scim}/Users`, { headers: { accept: MEDIA_TYPE } });
  await error(unauthorized, 401);
  expect(unauthorized.headers.get('www-authenticate')).toBe('Bearer realm="SCIM"');
  expect(await json(await send(filter), 200)).toMatchObject({
    schemas: [LIST_SCHEMA],
    totalResults: 0,
    Resources: [],
  });

  const createUserResponse = await send('/Users', { method: 'POST', body: userBody('Lovelace') });
  const user = await json(createUserResponse, 201);
  const userPath = `/Users/${encodeURIComponent(user.id)}`;
  const userLocation = `${scim}${userPath}`;
  expect(user).toMatchObject({ schemas: [USER_SCHEMA], externalId: userExternalId, userName, active: true });
  expect(user.meta).toMatchObject({ resourceType: 'User', location: userLocation });
  expect(createUserResponse.headers.get('location')).toBe(userLocation);
  expect(createUserResponse.headers.get('content-location')).toBe(userLocation);
  expect(await json(await send(filter), 200)).toMatchObject({
    totalResults: 1,
    Resources: [{ id: user.id }],
  });

  const replaced = await json(await send(userPath, { method: 'PUT', body: userBody('Byron') }), 200);
  expect(replaced).toMatchObject({ id: user.id, displayName: 'Ada Byron', active: true });
  const stored = await json(await send(userPath), 200);
  const unchanged = await json(
    await patch(userPath, [{ op: 'Replace', path: 'displayName', value: 'Ada Byron' }]),
    200,
  );
  expect(unchanged).toMatchObject({ id: user.id, displayName: 'Ada Byron' });
  expect(await json(await send(userPath), 200)).toEqual(stored);

  const createGroupResponse = await send('/Groups', {
    method: 'POST',
    body: {
      schemas: [GROUP_SCHEMA],
      externalId: `${options.testId}-finance-admins`,
      displayName: 'Finance administrators',
    },
  });
  const group = await json(createGroupResponse, 201);
  const groupPath = `/Groups/${encodeURIComponent(group.id)}`;
  expect(group).toMatchObject({ displayName: 'Finance administrators', members: [] });
  expect(createGroupResponse.headers.get('location')).toBe(`${scim}${groupPath}`);
  await checkpoint('group-created');
  const members = async () => (await json(await send(groupPath), 200)).members;
  const addMember = (id: string) =>
    patch(groupPath, [{ op: 'Add', path: 'members', value: [{ value: id }] }]);

  if (options.projectionFailure) {
    options.projectionFailure.enable();
    const failed = await addMember(user.id).finally(() => options.projectionFailure?.disable());
    expect(await error(failed, 500)).toEqual({
      schemas: [ERROR_SCHEMA],
      status: '500',
      detail: 'SCIM projection reconciliation failed',
    });
    expect(await members()).toEqual([]);
    await checkpoint('failed-add-rolled-back');
  }

  expect((await json(await addMember(user.id), 200)).members).toEqual([
    expect.objectContaining({ value: user.id }),
  ]);
  expect(await members()).toEqual([
    expect.objectContaining({ value: user.id, type: 'User', $ref: userLocation }),
  ]);
  await checkpoint('member-added');
  const okta = await patch(groupPath, [{ op: 'Remove', path: `members[value eq "${user.id}"]` }]);
  expect((await json(okta, 200)).members).toEqual([]);
  expect(await members()).toEqual([]);
  await checkpoint('okta-member-removed');
  await json(await addMember(user.id), 200);
  const entra = await patch(groupPath, [{ op: 'Remove', path: 'members', value: [{ value: user.id }] }]);
  expect((await json(entra, 200)).members).toEqual([]);
  expect(await members()).toEqual([]);
  await checkpoint('entra-member-removed');
  await json(await addMember(user.id), 200);
  expect(await members()).toEqual([expect.objectContaining({ value: user.id, $ref: userLocation })]);
  await checkpoint('member-restored');

  const setActive = (value: boolean) => patch(userPath, [{ op: 'Replace', path: 'active', value }]);
  expect(await json(await setActive(false), 200)).toMatchObject({ id: user.id, active: false });
  expect(await json(await send(userPath), 200)).toMatchObject({ active: false });
  expect(await members()).toEqual([expect.objectContaining({ value: user.id })]);
  await checkpoint('user-deactivated');
  expect(await json(await setActive(true), 200)).toMatchObject({ id: user.id, active: true });
  await checkpoint('user-reactivated');

  await noContent(await send(userPath, { method: 'DELETE' }));
  await error(await send(userPath), 404);
  expect(await members()).toEqual([]);
  await checkpoint('populated-user-deleted');
  expect(await json(await send(filter), 200)).toMatchObject({ totalResults: 0, Resources: [] });

  const reprovisionResponse = await send('/Users', { method: 'POST', body: userBody('Lovelace') });
  const reprovisioned = await json(reprovisionResponse, 201);
  const reprovisionedPath = `/Users/${encodeURIComponent(reprovisioned.id)}`;
  expect(reprovisioned).toMatchObject({ externalId: userExternalId, userName, active: true });
  expect(reprovisioned.id).not.toBe(user.id);
  expect(reprovisionResponse.headers.get('location')).toBe(`${scim}${reprovisionedPath}`);
  await checkpoint('user-reprovisioned');
  await json(await addMember(reprovisioned.id), 200);
  expect(await members()).toEqual([
    expect.objectContaining({ value: reprovisioned.id, $ref: `${scim}${reprovisionedPath}` }),
  ]);
  await checkpoint('reprovisioned-member-added');

  await noContent(await send(groupPath, { method: 'DELETE' }));
  await error(await send(groupPath), 404);
  expect(await json(await send(reprovisionedPath), 200)).toMatchObject({ active: true });
  await checkpoint('populated-group-deleted');
  await noContent(await send(reprovisionedPath, { method: 'DELETE' }));
  await error(await send(reprovisionedPath), 404);
  expect(await json(await send(filter), 200)).toMatchObject({ totalResults: 0, Resources: [] });
  await checkpoint('lifecycle-complete');
  return { userId: user.id, groupId: group.id, reprovisionedUserId: reprovisioned.id };
}
