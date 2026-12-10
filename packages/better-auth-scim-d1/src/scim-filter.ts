// SPDX-License-Identifier: MIT
import type { SCIMCollectionQueryError, SCIMQueryParseResult } from './collection-query-types.ts';
import { type SCIMResourceType, stripSCIMCoreAttributePrefix } from './resource-schema-registry.ts';

/** The attributes a User collection can be filtered on. */
export type SCIMUserFilterAttribute =
  | 'id'
  | 'userName'
  | 'externalId'
  | 'displayName'
  | 'emails.value'
  | 'emails.work.value';
/** The attributes a Group collection can be filtered on. */
export type SCIMGroupFilterAttribute = 'id' | 'displayName' | 'externalId';
export type SCIMFilterAttribute = SCIMUserFilterAttribute | SCIMGroupFilterAttribute;

/** The RFC 7644 comparison operators the filter grammar accepts. */
export type SCIMFilterOperator = 'eq' | 'ne' | 'co' | 'sw' | 'ew';

/** A parsed RFC 7644 filter over the attributes `Attribute`. */
export type SCIMFilter<Attribute extends string = SCIMFilterAttribute> =
  | { kind: 'compare'; attribute: Attribute; operator: SCIMFilterOperator; value: string }
  | { kind: 'present'; attribute: Attribute }
  | { kind: 'and' | 'or'; filters: readonly SCIMFilter<Attribute>[] }
  | { kind: 'not'; filter: SCIMFilter<Attribute> };

/** The most attribute expressions one filter may contain. */
export const SCIM_MAX_FILTER_EXPRESSIONS = 10;
const SUPPORTED_OPERATORS = new Set<string>(['eq', 'ne', 'co', 'sw', 'ew']);
const ORDERING_OPERATORS = new Set<string>(['gt', 'ge', 'lt', 'le']);

type Token = { kind: 'word' | 'value'; text: string } | { kind: '(' | ')' };

type SCIMFilterErrorCode = Extract<SCIMCollectionQueryError, { parameter: 'filter' }>['code'];

function failure(code: SCIMFilterErrorCode, detail: string): { ok: false; error: SCIMCollectionQueryError } {
  return { ok: false, error: { code, parameter: 'filter', scimType: 'invalidFilter', detail } };
}

function isSupportedOperator(operator: string): operator is SCIMFilterOperator {
  return SUPPORTED_OPERATORS.has(operator);
}

const syntax = (detail: string) => failure('invalid-filter-syntax', detail);

function readQuoted(filter: string, start: number): number | undefined {
  for (let index = start + 1; index < filter.length; index += 1) {
    if (filter[index] === '\\') index += 1;
    else if (filter[index] === '"') return index;
  }
  return undefined;
}

function tokenize(filter: string): SCIMQueryParseResult<Token[]> {
  const tokens: Token[] = [];
  let index = 0;
  while (index < filter.length) {
    const character = filter[index] ?? '';
    if (/\s/.test(character)) {
      index += 1;
    } else if (character === '(' || character === ')') {
      tokens.push({ kind: character });
      index += 1;
    } else if (character === '"') {
      const end = readQuoted(filter, index);
      if (end === undefined) return syntax('filter contains malformed quotes or brackets');
      tokens.push({ kind: 'value', text: filter.slice(index, end + 1) });
      index = end + 1;
    } else {
      let end = index;
      let depth = 0;
      while (end < filter.length) {
        const current = filter[end] ?? '';
        if (current === '"' && depth > 0) {
          const closing = readQuoted(filter, end);
          if (closing === undefined) return syntax('filter contains malformed quotes or brackets');
          end = closing + 1;
          continue;
        }
        if (current === '[') depth += 1;
        else if (current === ']') {
          if (depth === 0) return syntax('filter contains malformed quotes or brackets');
          depth -= 1;
        } else if (depth === 0 && (/\s/.test(current) || current === '(' || current === ')')) break;
        end += 1;
      }
      if (depth !== 0) return syntax('filter contains malformed quotes or brackets');
      tokens.push({ kind: 'word', text: filter.slice(index, end) });
      index = end;
    }
  }
  return { ok: true, value: tokens };
}

/** Maps a filter attribute path to the attribute it names, or undefined when it is not filterable. */
export function canonicalizeFilterAttribute(
  resourceType: SCIMResourceType,
  attribute: string,
): SCIMFilterAttribute | undefined {
  const normalized = stripSCIMCoreAttributePrefix(resourceType, attribute);
  if (/^emails\[\s*type\s+eq\s+"work"\s*\]\.value$/i.test(normalized)) {
    return resourceType === 'User' ? 'emails.work.value' : undefined;
  }
  if (!/^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)?$/.test(normalized)) return undefined;
  switch (normalized.toLowerCase()) {
    case 'id':
      return 'id';
    case 'externalid':
      return 'externalId';
    case 'displayname':
      return 'displayName';
    case 'username':
      return resourceType === 'User' ? 'userName' : undefined;
    case 'emails.value':
    case 'emails':
      return resourceType === 'User' ? 'emails.value' : undefined;
    default:
      return undefined;
  }
}

class FilterParser {
  #position = 0;
  #expressions = 0;
  readonly #tokens: readonly Token[];
  readonly #resourceType: SCIMResourceType;

  constructor(tokens: readonly Token[], resourceType: SCIMResourceType) {
    this.#tokens = tokens;
    this.#resourceType = resourceType;
  }

  get done(): boolean {
    return this.#position >= this.#tokens.length;
  }

  #peekWord(): string | undefined {
    const token = this.#tokens[this.#position];
    return token?.kind === 'word' ? token.text.toLowerCase() : undefined;
  }

  parseOr(): SCIMQueryParseResult<SCIMFilter> {
    return this.#parseJunction('or', () => this.#parseAnd());
  }

  #parseAnd(): SCIMQueryParseResult<SCIMFilter> {
    return this.#parseJunction('and', () => this.#parseUnary());
  }

  #parseJunction(
    kind: 'and' | 'or',
    operand: () => SCIMQueryParseResult<SCIMFilter>,
  ): SCIMQueryParseResult<SCIMFilter> {
    const first = operand();
    if (!first.ok) return first;
    const filters = [first.value];
    while (this.#peekWord() === kind) {
      this.#position += 1;
      const next = operand();
      if (!next.ok) return next;
      filters.push(next.value);
    }
    return { ok: true, value: filters.length === 1 ? first.value : { kind, filters } };
  }

  #parseUnary(): SCIMQueryParseResult<SCIMFilter> {
    const token = this.#tokens[this.#position];
    if (!token) return syntax('filter ends before an expression');
    if (
      token.kind === 'word' &&
      token.text.toLowerCase() === 'not' &&
      this.#tokens[this.#position + 1]?.kind === '('
    ) {
      this.#position += 1;
      const inner = this.#parseGroup();
      return inner.ok ? { ok: true, value: { kind: 'not', filter: inner.value } } : inner;
    }
    if (token.kind === '(') return this.#parseGroup();
    return this.#parseAttributeExpression();
  }

  #parseGroup(): SCIMQueryParseResult<SCIMFilter> {
    this.#position += 1;
    const inner = this.parseOr();
    if (!inner.ok) return inner;
    if (this.#tokens[this.#position]?.kind !== ')') return syntax('filter has an unclosed parenthesis');
    this.#position += 1;
    return inner;
  }

  #parseAttributeExpression(): SCIMQueryParseResult<SCIMFilter> {
    const attributeToken = this.#tokens[this.#position];
    const operatorToken = this.#tokens[this.#position + 1];
    if (attributeToken?.kind !== 'word' || operatorToken?.kind !== 'word') {
      return syntax('filter must use the form attribute operator "value"');
    }
    this.#expressions += 1;
    if (this.#expressions > SCIM_MAX_FILTER_EXPRESSIONS) {
      return syntax(`filter supports at most ${SCIM_MAX_FILTER_EXPRESSIONS} expressions`);
    }
    const operator = operatorToken.text.toLowerCase();
    if (operator !== 'pr' && !isSupportedOperator(operator)) {
      return ORDERING_OPERATORS.has(operator) || /^[a-z]{2}$/.test(operator)
        ? failure('unsupported-filter-operator', `filter operator ${operatorToken.text} is not supported`)
        : syntax('filter must use the form attribute operator "value"');
    }
    const attribute = canonicalizeFilterAttribute(this.#resourceType, attributeToken.text);
    if (!attribute) {
      return failure(
        'unsupported-filter-attribute',
        `filter attribute ${attributeToken.text} is not supported for ${this.#resourceType}`,
      );
    }
    if (operator === 'pr') {
      this.#position += 2;
      return { ok: true, value: { kind: 'present', attribute } };
    }
    const valueToken = this.#tokens[this.#position + 2];
    if (valueToken?.kind !== 'value' && valueToken?.kind !== 'word') {
      return syntax('filter must use the form attribute operator "value"');
    }
    let value: unknown;
    try {
      value = JSON.parse(valueToken.text);
    } catch {
      return failure('invalid-filter-value', 'filter comparison value must be a valid quoted JSON string');
    }
    if (typeof value !== 'string') {
      return failure('invalid-filter-value', 'filter comparison value must be a quoted string');
    }
    this.#position += 3;
    return {
      ok: true,
      value: { kind: 'compare', attribute, operator: operator, value },
    };
  }
}

/** Parses an RFC 7644 filter: comparisons (`eq ne co sw ew`), `pr`, `and`, `or`, `not` and parentheses. */
export function parseSCIMFilter(
  resourceType: SCIMResourceType,
  filter: string | undefined,
): SCIMQueryParseResult<SCIMFilter | undefined> {
  if (filter === undefined || filter.trim() === '') return { ok: true, value: undefined };
  const tokens = tokenize(filter.trim());
  if (!tokens.ok) return tokens;
  const parser = new FilterParser(tokens.value, resourceType);
  const parsed = parser.parseOr();
  if (!parsed.ok) return parsed;
  if (!parser.done) return syntax('filter has unexpected text after an expression');
  return parsed;
}
