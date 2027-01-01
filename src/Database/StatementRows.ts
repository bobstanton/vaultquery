import type { Statement, QueryExecResult } from 'sql.js';
import type { QueryRow, QueryValue } from './QueryValues';

export const BATCH_ROWS = 256;

type StatementRow = QueryRow;
type StatementParam = string | number | null | Uint8Array;
type MultiRowInsertRunner = (sql: string, params: StatementParam[]) => void;

export function queryStatementValues(stmt: Statement, params: StatementParam[] = []): QueryExecResult[] {
  try {
    stmt.bind(params);
    const values: QueryExecResult['values'] = [];

    while (stmt.step()) values.push(stmt.get());

    return values.length ? [{ columns: stmt.getColumnNames(), values }] : [];
  } finally {
    stmt.reset();
  }
}

export function collectStatementRows(stmt: Statement, transfers?: Set<ArrayBuffer>, onBatch?: (rows: StatementRow[]) => void): StatementRow[] {
  let results: StatementRow[] = [];

  if (!stmt.step()) return results;
  const columnNames = stmt.getColumnNames();

  do {
    if (onBatch && results.length === BATCH_ROWS) {
      onBatch(results);
      results = [];
    }

    results.push(rowFromStatementValues(columnNames, stmt.get(), transfers));
  } while (stmt.step());

  return results;
}

export function runPreparedStatement(stmt: Statement, params: StatementParam[] = []): void {
  withPreparedStatement(stmt, params, () => { stmt.step(); });
}

export function queryStatementRows(stmt: Statement, params: StatementParam[] = [], transfers?: Set<ArrayBuffer>, onBatch?: (rows: StatementRow[]) => void): StatementRow[] {
  return withPreparedStatement(stmt, params, () => collectStatementRows(stmt, transfers, onBatch));
}

function withPreparedStatement<T>(stmt: Statement, params: StatementParam[], work: () => T): T {
  try {
    if (params.length > 0) {
      stmt.bind(params);
    }

    return work();
  }
  finally {
    stmt.reset();
  }
}

function getCachedMultiRowInsertSql(cache: Map<string, string>, baseSQL: string, columnsCount: number, rowCount: number): string {
  const cacheKey = `${baseSQL}\0${columnsCount}\0${rowCount}`;
  const cached = cache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const placeholder = `(${Array(columnsCount).fill('?').join(', ')})`;
  const sql = baseSQL + Array(rowCount).fill(placeholder).join(', ');

  cache.set(cacheKey, sql);

  return sql;
}

export function runMultiRowInsertBatches(cache: Map<string, string>, baseSQL: string, columnsCount: number, rows: StatementParam[][], maxRowsPerBatch: number, run: MultiRowInsertRunner): void {
  if (rows.length === 0) return;

  for (let i = 0; i < rows.length; i += maxRowsPerBatch) {
    const batch = rows.slice(i, i + maxRowsPerBatch);
    const sql = getCachedMultiRowInsertSql(cache, baseSQL, columnsCount, batch.length);
    const params = batch.flat();

    run(sql, params);
  }
}

export function rowFromStatementValues(columnNames: string[], values: readonly QueryValue[], transfers?: Set<ArrayBuffer>): StatementRow {
  const row: StatementRow = {};

  for (let i = 0; i < columnNames.length; i++) {
    const colName = columnNames[i];

    if (!Object.prototype.hasOwnProperty.call(row, colName)) {
      const value = values[i];

      if (transfers && value instanceof Uint8Array && value.buffer instanceof ArrayBuffer) transfers.add(value.buffer);
      if (colName === '__proto__') {
        Object.defineProperty(row, colName, { value, enumerable: true, writable: true, configurable: true });
      }
      else row[colName] = value;
    }
  }

  return row;
}
