// SPDX-License-Identifier: MIT

/** Cloudflare D1's cap on the parameters bound to one statement, in a batch as much as alone. */
export const D1_MAX_BOUND_PARAMETERS = 100;

/** Cloudflare D1's cap on the length of one statement's SQL, in bytes. */
export const D1_MAX_STATEMENT_BYTES = 100_000;

/**
 * The largest JSON array the plugin binds as one parameter, in UTF-8 bytes.
 *
 * Statements that act on a list of rows bind the list as one JSON array and read it with
 * `json_each`, so their parameter count never grows with the list. This bound keeps each such
 * statement, its SQL and every bound value counted together, under {@link D1_MAX_STATEMENT_BYTES}.
 */
export const SCIM_MAX_JSON_PARAMETER_BYTES = 64 * 1024;

const encoder = new TextEncoder();

/** The UTF-8 length of a string, in bytes. */
export function utf8Length(value: string): number {
  return encoder.encode(value).byteLength;
}

/**
 * Splits values, in order, into JSON arrays that each encode to at most `maxBytes` UTF-8 bytes,
 * for statements that bind a list as one JSON parameter. An empty list gives no chunks. A single
 * value too large for `maxBytes` throws: no statement could carry it.
 */
export function chunkJSONArray(
  values: readonly unknown[],
  maxBytes: number = SCIM_MAX_JSON_PARAMETER_BYTES,
): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  // The brackets of the array being built.
  let size = 2;
  for (const value of values) {
    const encoded = JSON.stringify(value);
    const length = utf8Length(encoded);
    if (length + 2 > maxBytes) {
      throw new RangeError(`A value of ${length} bytes cannot be bound within ${maxBytes} bytes.`);
    }
    const separator = current.length > 0 ? 1 : 0;
    if (size + separator + length > maxBytes) {
      chunks.push(`[${current.join(',')}]`);
      current = [];
      size = 2;
    }
    size += (current.length > 0 ? 1 : 0) + length;
    current.push(encoded);
  }
  if (current.length > 0) chunks.push(`[${current.join(',')}]`);
  return chunks;
}

/**
 * Prepares one statement per chunk of `values`, binding each chunk as a JSON array where `bind`
 * places it among the statement's other parameters. No values, no statements.
 */
export function prepareChunked(
  database: Pick<D1Database, 'prepare'>,
  sql: string,
  values: readonly unknown[],
  bind: (chunk: string) => readonly unknown[],
): D1PreparedStatement[] {
  return chunkJSONArray(values).map((chunk) => database.prepare(sql).bind(...bind(chunk)));
}
