// SPDX-License-Identifier: MIT
import type { SCIMFilter, SCIMFilterAttribute, SCIMFilterOperator } from './scim-filter.ts';

/** How one filterable attribute is stored. */
export interface SCIMFilterColumn {
  /** The SQL column expression. */
  readonly sql: string;
  /**
   * `exact`: compared as stored. `lowercase`: stored lowercased; values are lowercased too, which
   * makes the comparison case-insensitive. `email-index`: a `|`-delimited list of lowercased addresses.
   */
  readonly storage: 'exact' | 'lowercase' | 'email-index';
}

/** A compiled filter: an SQL boolean expression and its parameters, in order. */
export interface SCIMFilterSQL {
  readonly sql: string;
  readonly params: readonly unknown[];
}

function compileComparison(
  column: SCIMFilterColumn,
  operator: SCIMFilterOperator,
  raw: string,
): SCIMFilterSQL {
  const value = column.storage === 'exact' ? raw : raw.toLowerCase();
  const { sql } = column;
  if (column.storage === 'email-index') {
    if (value.includes('|')) return { sql: operator === 'ne' ? '1' : '0', params: [] };
    switch (operator) {
      case 'eq':
        return { sql: `instr(${sql}, '|' || ? || '|') > 0`, params: [value] };
      case 'ne':
        return { sql: `instr(${sql}, '|' || ? || '|') = 0`, params: [value] };
      case 'co':
        return { sql: `instr(${sql}, ?) > 0`, params: [value] };
      case 'sw':
        return { sql: `instr(${sql}, '|' || ?) > 0`, params: [value] };
      default:
        return { sql: `instr(${sql}, ? || '|') > 0`, params: [value] };
    }
  }
  switch (operator) {
    case 'eq':
      return { sql: `${sql} = ?`, params: [value] };
    case 'ne':
      return { sql: `${sql} IS NOT ?`, params: [value] };
    case 'co':
      return { sql: `instr(${sql}, ?) > 0`, params: [value] };
    case 'sw':
      return { sql: `substr(${sql}, 1, length(?)) = ?`, params: [value, value] };
    default:
      return value === ''
        ? { sql: `${sql} IS NOT NULL`, params: [] }
        : { sql: `substr(${sql}, -length(?)) = ?`, params: [value, value] };
  }
}

/** Compiles a parsed filter to SQL over the given attribute columns. */
export function compileSCIMFilter(
  filter: SCIMFilter,
  columns: Readonly<Partial<Record<SCIMFilterAttribute, SCIMFilterColumn>>>,
): SCIMFilterSQL {
  const columnOf = (attribute: SCIMFilterAttribute): SCIMFilterColumn => {
    const column = columns[attribute];
    if (!column) throw new TypeError(`No column stores the filter attribute ${attribute}`);
    return column;
  };
  switch (filter.kind) {
    case 'compare':
      return compileComparison(columnOf(filter.attribute), filter.operator, filter.value);
    case 'present': {
      const column = columnOf(filter.attribute);
      return {
        sql:
          column.storage === 'email-index'
            ? `length(${column.sql}) > 2`
            : `(${column.sql} IS NOT NULL AND ${column.sql} <> '')`,
        params: [],
      };
    }
    case 'not': {
      const inner = compileSCIMFilter(filter.filter, columns);
      return { sql: `NOT COALESCE((${inner.sql}), 0)`, params: inner.params };
    }
    default: {
      const parts = filter.filters.map((part) => compileSCIMFilter(part, columns));
      return {
        sql: `(${parts.map((part) => `(${part.sql})`).join(` ${filter.kind.toUpperCase()} `)})`,
        params: parts.flatMap((part) => part.params),
      };
    }
  }
}
