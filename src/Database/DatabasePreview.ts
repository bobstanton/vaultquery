import type { Database, SqlValue } from 'sql.js';
import type { BrowserTable } from './InspectDatabase';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';

export interface PageRequest {
  table: string;
  offset: number;
  limit: number;
  filters: [string, string][];
  sort: [string, boolean][];
  count: boolean;
}

export interface PageResponse {
  rows: (string | number | null)[][];
  total?: number;
  matched?: number;
}

export type PreviewRequest = { data: ArrayBuffer; wasmBinary: ArrayBuffer } | PageRequest;
export type PreviewResponse = { schema: BrowserTable[] } | PageResponse | { error: string };

export function previewPage(db: Database, request: PageRequest): PageResponse {
  const from = ' FROM ' + quoteIdentifier(request.table) + ' AS t';
  const params = request.filters.map(([, text]) => text.toLowerCase());
  const lower = params.some(text => /[\u0080-\uffff]/.test(text)) ? '_vq_lower' : 'lower';

  if (lower === '_vq_lower') db.create_function(lower, (value: unknown) => typeof value === 'string' ? value.toLowerCase() : null);
  const predicates = request.filters.map(([field]) => {
    const column = 't.' + quoteIdentifier(field);
    const value = `CASE typeof(${column}) WHEN 'blob' THEN '[BLOB, ' || length(${column}) || ' bytes]' ELSE CAST(${column} AS TEXT) END`;

    return `instr(${lower}(${value}), ?) > 0`;
  });
  const where = predicates.length ? ' WHERE ' + predicates.join(' AND ') : '';
  const order = request.sort.map(([field, asc]) => 't.' + quoteIdentifier(field) + (asc ? ' ASC' : ' DESC'));
  const orderBy = order.length ? ' ORDER BY ' + order.join(', ') : '';
  const result: PageResponse = { rows: [] };

  if (request.count) {
    result.total = Number(db.exec('SELECT count(*)' + from)[0].values[0][0]);
    result.matched = where ? Number(db.exec('SELECT count(*)' + from + where, params)[0].values[0][0]) : result.total;
    if (!result.matched) return result;
  }

  const statement = db.prepare('SELECT t.*' + from + where + orderBy + ' LIMIT ? OFFSET ?', [...params, request.limit, request.offset]);
  const precise = statement as { get(params: null, options: { useBigInt: true }): (SqlValue | bigint)[] };

  try {
    while (statement.step()) {
      result.rows.push(precise.get(null, { useBigInt: true }).map(value => {
        if (value instanceof Uint8Array) return '[BLOB, ' + value.byteLength + ' bytes]';
        if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
        if (typeof value === 'string' && value.length > 4096) return value.slice(0, 4096) + '...';

        return value;
      }));
    }

    return result;
  } finally {
    statement.free();
  }
}

export function databaseAlias(path: string): string {
  const stem = path.split('/').pop()?.replace(/\.[^.]+$/, '').replace(/[^a-z0-9_]+/gi, '_') ?? '';

  return /^[a-z]/i.test(stem) && !/^(main|temp|sqlite_.*)$/i.test(stem) ? stem : 'db_' + stem;
}

export function attachmentBlock(path: string): string {
  return ['~~~vaultquery-sqlite', 'id: ' + JSON.stringify(databaseAlias(path)), 'path: ' + JSON.stringify(path), '~~~'].join('\n');
}

export function previewQuery(path: string, table: string): string {
  return 'SELECT * FROM ' + quoteIdentifier(databaseAlias(path)) + '.' + quoteIdentifier(table) + ';';
}

export function columnConstraints(column: BrowserTable['columns'][number]): string {
  return [
    column.primaryKey ? 'PK' + (column.primaryKey > 1 ? ' ' + column.primaryKey : '') : '',
    column.notNull ? 'NOT NULL' : '',
    ...column.references.map(reference => 'FK references ' + reference),
    column.defaultValue === null ? '' : 'DEFAULT ' + column.defaultValue,
  ].filter(Boolean).join(', ');
}

function markdown(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\|`*_[\]<>#]/g, '\\$&');
}

export function markdownSchema(tables: BrowserTable[]): string {
  return tables.map(table => [
    '## ' + markdown(table.name) + (table.type === 'view' ? ' (view)' : ''), '',
    '| Column | Type | Constraints |', '| --- | --- | --- |',
    ...table.columns.map(column => '| ' + [column.name, column.type, columnConstraints(column)].map(markdown).join(' | ') + ' |'),
  ].join('\n')).join('\n\n');
}
