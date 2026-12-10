// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-entra-conformance.test.ts, scim-enterprise-user.test.ts, scim-groups-v2.test.ts and scim-user-patch.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import {
  ENTRA_ARRAY_WRAPPED_GROUP_REPLACE,
  ENTRA_DISABLE_USER,
  ENTRA_DISABLE_USER_STRING_BOOLEAN,
  ENTRA_EMPTY_PATCH,
  ENTRA_ENABLE_USER_STRING_BOOLEAN,
  ENTRA_FLAT_KEY_REPLACE,
  ENTRA_UPDATE_GROUP_DISPLAY_NAME,
  ENTRA_UPDATE_USER_MULTI_VALUED,
  ENTRA_UPDATE_USER_SINGLE_VALUED,
  entraAddMembers,
  entraRemoveMemberByFilter,
  entraRemoveMembers,
} from './fixtures/entra-patch-requests.ts';
import { rows } from './support/auth.ts';
import { createEntraInstance } from './support/entra.ts';
import { at, SCIM_ENTERPRISE_USER_SCHEMA } from './support/scim-http.ts';

const memberValues = (group: Record<string, unknown>) =>
  (Array.isArray(group['members']) ? group['members'] : []).map((member: unknown) => at(member, 'value'));

describe('recorded Microsoft Entra ID User PATCH requests', () => {
  it('applies capitalized ops, a work-email filter path and a name sub-attribute', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({
      userName: 'entra-multi@example.com',
      name: { givenName: 'Ada', familyName: 'Lovelace' },
      emails: [{ value: 'entra-multi@example.com', type: 'work', primary: true }],
    });
    const patched = await entra.sendJSON(
      'PATCH',
      `/Users/${String(user['id'])}`,
      ENTRA_UPDATE_USER_MULTI_VALUED,
    );
    expect(patched.status).toBe(200);
    expect(at(patched.body, 'emails', 0)).toMatchObject({
      value: 'updatedemail@microsoft.com',
      type: 'work',
    });
    expect(at(patched.body, 'name', 'familyName')).toBe('updatedFamilyName');
    const listed = await entra.sendJSON(
      'GET',
      `/Users?filter=${encodeURIComponent('emails[type eq "work"].value eq "updatedEmail@microsoft.com"')}`,
    );
    expect(listed.body['totalResults']).toBe(1);
  });

  it('applies a single-valued userName replacement', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({ userName: 'entra-single@example.com' });
    const patched = await entra.sendJSON(
      'PATCH',
      `/Users/${String(user['id'])}`,
      ENTRA_UPDATE_USER_SINGLE_VALUED,
    );
    expect(patched).toMatchObject({
      status: 200,
      body: { userName: '5b50642d-79fc-4410-9e90-4c077cdd1a59@testuser.com' },
    });
  });

  it('disables a user with a Boolean, and with the string Booleans Entra also sends', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({ userName: 'entra-active@example.com' });
    const path = `/Users/${String(user['id'])}`;
    expect(await entra.sendJSON('PATCH', path, ENTRA_DISABLE_USER)).toMatchObject({
      body: { active: false },
    });
    expect(await entra.sendJSON('PATCH', path, ENTRA_ENABLE_USER_STRING_BOOLEAN)).toMatchObject({
      body: { active: true },
    });
    expect(await entra.sendJSON('PATCH', path, ENTRA_DISABLE_USER_STRING_BOOLEAN)).toMatchObject({
      status: 200,
      body: { active: false },
    });
    expect(await rows<{ active: number }>('scim_user')).toEqual([expect.objectContaining({ active: 0 })]);
  });

  it('applies the pathless replace with flat, dotted and URN-qualified Enterprise keys', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', SCIM_ENTERPRISE_USER_SCHEMA],
      userName: 'flat-key-replace@example.com',
      name: { formatted: 'Original' },
      emails: [{ value: 'flat-key-replace@example.com', primary: true }],
      phoneNumbers: [{ value: '+1-555-0100', primary: true }],
      roles: [{ value: 'engineer', display: 'Engineer', primary: true }],
      entitlements: [{ value: 'vpn', display: 'VPN', primary: true }],
      [SCIM_ENTERPRISE_USER_SCHEMA]: { manager: 'manager-id' },
    });
    const patched = await entra.sendJSON('PATCH', `/Users/${String(user['id'])}`, ENTRA_FLAT_KEY_REPLACE);
    expect(patched).toMatchObject({
      status: 200,
      body: {
        displayName: 'Flat Key Replace',
        name: { formatted: 'Replaced', givenName: 'First' },
        emails: [{ value: 'flat-key-replaced@example.com', primary: true }],
        phoneNumbers: [{ value: '+1-555-0199', primary: true }],
        roles: [{ value: 'senior-engineer', primary: true }],
        entitlements: [{ value: 'vpn-admin', primary: true }],
        [SCIM_ENTERPRISE_USER_SCHEMA]: { employeeNumber: '99999', manager: { value: 'manager-id' } },
      },
    });
  });

  it('treats an empty Operations array as a no-op that writes nothing', async () => {
    const entra = await createEntraInstance();
    const user = await entra.createUser({ userName: 'entra-noop@example.com', displayName: 'No Op' });
    const before = await rows('scim_user');
    const patched = await entra.sendJSON('PATCH', `/Users/${String(user['id'])}`, ENTRA_EMPTY_PATCH);
    expect(patched).toMatchObject({ status: 200, body: { displayName: 'No Op' } });
    expect(await rows('scim_user')).toEqual(before);
  });
});

describe('recorded Microsoft Entra ID Group PATCH requests', () => {
  it('adds a member with a null $ref, then removes it through the value list and the value filter', async () => {
    const entra = await createEntraInstance();
    const ada = await entra.createUser({ userName: 'entra-member-ada@example.com' });
    const bob = await entra.createUser({ userName: 'entra-member-bob@example.com' });
    const group = await entra.createGroup({ displayName: 'Entra Members' });
    const path = `/Groups/${String(group['id'])}`;
    await entra.sendJSON('PATCH', path, entraAddMembers(String(ada['id'])));
    const added = await entra.sendJSON('PATCH', path, entraAddMembers(String(bob['id'])));
    expect(added.status).toBe(200);
    expect(memberValues(added.body)).toEqual(expect.arrayContaining([ada['id'], bob['id']]));
    expect(memberValues(added.body)).toHaveLength(2);
    const removedByList = await entra.sendJSON('PATCH', path, entraRemoveMembers(String(ada['id'])));
    expect(memberValues(removedByList.body)).toEqual([bob['id']]);
    const removedByFilter = await entra.sendJSON('PATCH', path, entraRemoveMemberByFilter(String(bob['id'])));
    expect(removedByFilter).toMatchObject({ status: 200, body: { members: [] } });
    expect(await rows('scim_group_member')).toEqual([]);
  });

  it('replaces non-member attributes, including array-wrapped values', async () => {
    const entra = await createEntraInstance();
    const group = await entra.createGroup({
      displayName: 'Engineering',
      externalId: 'directory-engineering',
    });
    const path = `/Groups/${String(group['id'])}`;
    expect(await entra.sendJSON('PATCH', path, ENTRA_UPDATE_GROUP_DISPLAY_NAME)).toMatchObject({
      status: 200,
      body: { displayName: '1879db59-3bdf-4490-ad68-ab880a269474updatedDisplayName' },
    });
    expect(await entra.sendJSON('PATCH', path, ENTRA_ARRAY_WRAPPED_GROUP_REPLACE)).toMatchObject({
      status: 200,
      body: { displayName: 'Platform', externalId: 'directory-platform' },
    });
  });

  it('treats an empty Operations array as a no-op Group PATCH that writes nothing', async () => {
    const entra = await createEntraInstance();
    const group = await entra.createGroup({ displayName: 'No Op Group' });
    const before = await rows('scim_group');
    const patched = await entra.sendJSON('PATCH', `/Groups/${String(group['id'])}`, ENTRA_EMPTY_PATCH);
    expect(patched).toMatchObject({ status: 200, body: { displayName: 'No Op Group' } });
    expect(await rows('scim_group')).toEqual(before);
  });
});
