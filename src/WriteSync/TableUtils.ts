import { asNum, asStr } from './types';
import { createTableKey } from '../utils/StringUtils';
import { formatUnknownValue } from '../utils/ResultFormatUtils';
import { logger as rootLogger } from '../utils/logger';

import type { TableCellRow } from '../Services/ContentLocationService';

const logger = rootLogger.scope('WriteSync');

type Row = Record<string, unknown>;
type CellsByTable = Map<string, TableCellRow[]>;
type TableLineNumbers = Map<string, number | null>;
type QueryMaxRow = (path: string, tableIndex: number) => Promise<number>;

function parseRowJson(row: Row): Row {
  if (typeof row.row_json !== 'string') return {};

  try {
    const parsed: unknown = JSON.parse(row.row_json);

    if (isRow(parsed)) return parsed;
    logger.warn('row_json must be an object', row.row_json);
  }
  catch (e) {
    logger.warn('Failed to parse row_json', e);
  }

  return {};
}

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractRowTableKey(r: Row, affectedTables: Set<string>, tableLineNumbers: TableLineNumbers): { path: string; table_index: number; tableKey: string } {
  const path = asStr(r.path);
  const table_index = asNum(r.table_index, 0);
  const tableKey = createTableKey(path, table_index);

  affectedTables.add(tableKey);
  const tableLineNumber = asNum(r.table_line_number, null);

  if (!tableLineNumbers.has(tableKey) || (tableLineNumber != null && tableLineNumbers.get(tableKey) == null)) {
    tableLineNumbers.set(tableKey, tableLineNumber);
  }

  return { path, table_index, tableKey };
}

function appendCellsFromObject(cellsByTable: CellsByTable, tableKey: string, path: string, table_index: number, row_index: number, obj: Row, tableLineNumbers: TableLineNumbers): void {
  const tableCells = cellsByTable.get(tableKey) || [];
  let isFirstCellForTable = tableCells.length === 0;

  for (const [column_name, v] of Object.entries(obj)) {
    const cell: TableCellRow = {
      path,
      table_index,
      row_index,
      column_name,
      cell_value: formatUnknownValue(v),
      start_offset: null,
      end_offset: null,
    };

    if (isFirstCellForTable && tableLineNumbers.get(tableKey) != null) {
      cell.line_number = tableLineNumbers.get(tableKey);
      isFirstCellForTable = false;
    }

    tableCells.push(cell);
  }

  cellsByTable.set(tableKey, tableCells);
}

export async function appendCellsFromTableRows(rows: Row[], affectedTables: Set<string>, cellsByTable: CellsByTable, queryMaxRow: QueryMaxRow): Promise<void> {
  const tableLineNumbers = new Map<string, number | null>();
  const maxRowByTable = new Map<string, number>();

  for (const row of rows) {
    const { path, table_index, tableKey } = extractRowTableKey(row, affectedTables, tableLineNumbers);
    const nextIndex = maxRowByTable.get(tableKey) ?? await queryMaxRow(path, table_index);
    const rowIndex = asNum(row.row_index, nextIndex);

    maxRowByTable.set(tableKey, nextIndex + 1);

    appendCellsFromObject(cellsByTable, tableKey, path, table_index, rowIndex, parseRowJson(row), tableLineNumbers);
  }
}
