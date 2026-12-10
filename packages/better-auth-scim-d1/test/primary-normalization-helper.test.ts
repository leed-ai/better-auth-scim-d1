// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/scim-active-normalization.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { describe, expect, it } from 'vite-plus/test';

import { normalizeSCIMUserEntraCompatibilityRequestBody } from '../src/active-normalization.ts';
import { at, SCIM_PATCH_SCHEMA, SCIM_USER_SCHEMA } from './support/scim-http.ts';

function patchOf(operation: Record<string, unknown>) {
  return { schemas: [SCIM_PATCH_SCHEMA], Operations: [operation] };
}

describe('SCIM User multi-valued primary ingress helper', () => {
  it.each([
    ['true', true],
    ['True', true],
    ['TRUE', true],
    ['tRuE', true],
    ['false', false],
    ['False', false],
    ['FALSE', false],
    ['fAlSe', false],
  ] as const)(
    'normalizes the exact case-insensitive string %s for every multi-valued primary at POST and PUT boundaries',
    (value, expected) => {
      for (const method of ['POST', 'PUT'] as const) {
        const body = {
          schemas: [SCIM_USER_SCHEMA],
          userName: 'primary-boundary@example.com',
          emails: [{ value: 'primary-boundary@example.com', type: 'work', primary: value }],
          phoneNumbers: [{ value: '+1-555-0100', primary: value }],
          addresses: [{ formatted: '1 Infinite Loop', primary: value }],
          roles: [{ value: 'engineer', primary: value }],
          entitlements: [{ value: 'license', primary: value }],
        };
        const normalized = normalizeSCIMUserEntraCompatibilityRequestBody(method, body);

        expect(normalized).not.toBe(body);
        for (const attribute of ['emails', 'phoneNumbers', 'addresses', 'roles', 'entitlements']) {
          expect(at(normalized, attribute, 0, 'primary')).toBe(expected);
        }
        expect(body.emails[0]?.primary).toBe(value);
      }
    },
  );

  it.each([true, false, ' true', 'true ', ' false ', '', 'yes', '1', '0', 1, 0, null, [], {}] as const)(
    'leaves the rejected near-miss primary value unchanged at POST and PUT boundaries',
    (value) => {
      for (const method of ['POST', 'PUT'] as const) {
        const body = {
          schemas: [SCIM_USER_SCHEMA],
          userName: 'primary-near-miss@example.com',
          emails: [{ value: 'primary-near-miss@example.com', primary: value }],
        };
        expect(normalizeSCIMUserEntraCompatibilityRequestBody(method, body)).toBe(body);
      }
    },
  );

  it('copies only the multi-valued entries whose primary value changes', () => {
    const untouchedEmail = { value: 'untouched@example.com', type: 'home', primary: true };
    const body = {
      schemas: [SCIM_USER_SCHEMA],
      userName: 'copy-on-write@example.com',
      emails: [{ value: 'changed@example.com', type: 'work', primary: 'True' }, untouchedEmail],
    };
    const normalized = normalizeSCIMUserEntraCompatibilityRequestBody('POST', body);

    expect(normalized).not.toBe(body);
    expect(at(normalized, 'emails', 0)).toEqual({ ...body.emails[0], primary: true });
    expect(at(normalized, 'emails', 1)).toBe(untouchedEmail);
    expect(body.emails[0]?.primary).toBe('True');
  });

  it('normalizes a filtered-path value targeting the primary sub-attribute directly', () => {
    const body = patchOf({ op: 'replace', path: 'emails[type eq "work"].primary', value: 'true' });
    expect(normalizeSCIMUserEntraCompatibilityRequestBody('PATCH', body)).toEqual(
      patchOf({ op: 'replace', path: 'emails[type eq "work"].primary', value: true }),
    );
  });

  it('normalizes a filtered-path value with whitespace around the filter and dot', () => {
    const body = patchOf({ op: 'replace', path: 'roles [ type eq "engineer" ] . primary', value: 'true' });
    expect(normalizeSCIMUserEntraCompatibilityRequestBody('PATCH', body)).toEqual(
      patchOf({ op: 'replace', path: 'roles [ type eq "engineer" ] . primary', value: true }),
    );
  });

  it('normalizes primary inside a filtered-path element replace value', () => {
    const body = patchOf({
      op: 'replace',
      path: 'addresses[type eq "work"]',
      value: { formatted: '1 Infinite Loop', primary: 'true' },
    });
    expect(normalizeSCIMUserEntraCompatibilityRequestBody('PATCH', body)).toEqual(
      patchOf({
        op: 'replace',
        path: 'addresses[type eq "work"]',
        value: { formatted: '1 Infinite Loop', primary: true },
      }),
    );
  });

  it('normalizes primary inside an unfiltered attribute-path array replace value', () => {
    const body = patchOf({ op: 'replace', path: 'roles', value: [{ value: 'engineer', primary: 'true' }] });
    expect(normalizeSCIMUserEntraCompatibilityRequestBody('PATCH', body)).toEqual(
      patchOf({ op: 'replace', path: 'roles', value: [{ value: 'engineer', primary: true }] }),
    );
  });

  it('normalizes a direct unfiltered primary sub-attribute path target', () => {
    const body = patchOf({ op: 'replace', path: 'emails.primary', value: 'false' });
    expect(normalizeSCIMUserEntraCompatibilityRequestBody('PATCH', body)).toEqual(
      patchOf({ op: 'replace', path: 'emails.primary', value: false }),
    );
  });

  it('normalizes active and multi-valued primary fields inside a pathless full-resource PATCH value', () => {
    const body = patchOf({
      op: 'replace',
      value: {
        active: 'true',
        emails: [{ value: 'a@example.com', primary: 'true' }],
        addresses: [{ formatted: '1 Infinite Loop', primary: 'TRUE' }],
      },
    });
    expect(normalizeSCIMUserEntraCompatibilityRequestBody('PATCH', body)).toEqual(
      patchOf({
        op: 'replace',
        value: {
          active: true,
          emails: [{ value: 'a@example.com', primary: true }],
          addresses: [{ formatted: '1 Infinite Loop', primary: true }],
        },
      }),
    );
  });

  it('leaves an untouched PATCH operation unchanged', () => {
    const body = patchOf({ op: 'replace', path: 'displayName', value: 'False' });
    expect(normalizeSCIMUserEntraCompatibilityRequestBody('PATCH', body)).toEqual(body);
  });
});
