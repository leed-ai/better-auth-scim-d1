// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vite-plus/test';

import {
  chunkJSONArray,
  D1_MAX_BOUND_PARAMETERS,
  D1_MAX_STATEMENT_BYTES,
  SCIM_MAX_JSON_PARAMETER_BYTES,
  utf8Length,
} from '../src/d1-limits.ts';
import { testDatabase } from './support/database.ts';
import { D1LimitError } from './support/d1-limits.ts';

describe('the D1 limit harness', () => {
  it('fails a statement with more bound parameters than D1 accepts', () => {
    const database = testDatabase();
    const sql = `SELECT ${Array.from({ length: D1_MAX_BOUND_PARAMETERS + 1 }, () => '?').join(', ')}`;
    const values = Array.from({ length: D1_MAX_BOUND_PARAMETERS + 1 }, (_, index) => index);
    expect(() => database.prepare(sql).bind(...values)).toThrow(D1LimitError);
    expect(() => database.prepare(sql).bind(...values.slice(1))).not.toThrow();
  });

  it('fails SQL longer than D1 accepts, and a statement whose values take it past the limit', () => {
    const database = testDatabase();
    expect(() => database.prepare(`SELECT '${'x'.repeat(D1_MAX_STATEMENT_BYTES)}'`)).toThrow(D1LimitError);
    expect(() => database.prepare('SELECT ?').bind('x'.repeat(D1_MAX_STATEMENT_BYTES))).toThrow(D1LimitError);
  });

  it('lets an ordinary statement run', async () => {
    expect(await testDatabase().prepare('SELECT ? AS n').bind(1).first()).toEqual({ n: 1 });
  });
});

describe('chunkJSONArray', () => {
  it('returns nothing for no values and one chunk for a short list', () => {
    expect(chunkJSONArray([])).toEqual([]);
    expect(chunkJSONArray(['a', 'b'])).toEqual(['["a","b"]']);
  });

  it('keeps every value, in order, in chunks within the byte budget', () => {
    const values = Array.from({ length: 5000 }, (_, index) => `scim-user-${index}-é`);
    const chunks = chunkJSONArray(values);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(utf8Length(chunk)).toBeLessThanOrEqual(SCIM_MAX_JSON_PARAMETER_BYTES);
    expect(chunks.flatMap((chunk): unknown[] => JSON.parse(chunk))).toEqual(values);
  });

  it('fills chunks exactly to the budget', () => {
    expect(chunkJSONArray(['ab', 'cd', 'ef'], 11)).toEqual(['["ab","cd"]', '["ef"]']);
  });

  it('refuses a value no chunk could hold', () => {
    expect(() => chunkJSONArray(['x'.repeat(20)], 10)).toThrow(RangeError);
  });
});
