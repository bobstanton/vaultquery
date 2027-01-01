export interface CsvFormat {
  readonly kind: 'csv';
  readonly bom: boolean;
  readonly newline: '\n' | '\r\n';
  readonly terminalNewline: boolean;
}

export interface JsonArrayView {
  readonly steps: string[][];
  readonly wrapper?: boolean;
  readonly suffix?: number;
  readonly fields: string[];
}

export interface JsonFormat {
  readonly arrays?: JsonArrayView[];
  readonly single?: boolean;
  readonly kind: 'json';
  readonly bom: boolean;
  readonly indent: string;
  readonly newline: '\n' | '\r\n';
  readonly terminalNewline: boolean;
  readonly root: string | null;
  readonly scalarRows: boolean;
  readonly unsafeIntegers: boolean;
}

export type TabularFormat = CsvFormat | JsonFormat;
export type DataFileFormat = TabularFormat['kind'];

export type TabularColumnType = 'TEXT' | 'INTEGER' | 'REAL' | 'BOOLEAN' | 'JSON';

const TABULAR_COLUMN_TYPES: Record<TabularColumnType, true> = { TEXT: true, INTEGER: true, REAL: true, BOOLEAN: true, JSON: true };

export interface TabularColumn {
  readonly name: string;
  readonly type: TabularColumnType;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function isTabularColumn(value: unknown): value is TabularColumn {
  return isObject(value) && typeof value.name === 'string' && typeof value.type === 'string' && Object.prototype.hasOwnProperty.call(TABULAR_COLUMN_TYPES, value.type);
}

export function isTabularFormat(value: unknown): value is TabularFormat {
  if (!isObject(value) || typeof value.bom !== 'boolean' || typeof value.terminalNewline !== 'boolean' || (value.newline !== '\n' && value.newline !== '\r\n')) return false;
  if (value.kind === 'csv') return true;

  const strings = (keys: unknown): boolean => Array.isArray(keys) && keys.every(key => typeof key === 'string' && !key.includes('\0'));

  return value.kind === 'json' && (value.arrays === undefined || (Array.isArray(value.arrays) && value.arrays.every(view =>
    isObject(view) && (view.suffix === undefined || Number.isSafeInteger(view.suffix)) && strings(view.fields) && Array.isArray(view.steps) && view.steps.length && view.steps.every(strings) && Array.isArray(view.steps[0]) && view.steps[0].length)))
    && typeof value.indent === 'string' && (value.root === null || typeof value.root === 'string') && typeof value.scalarRows === 'boolean' && typeof value.unsafeIntegers === 'boolean';
}

export type TabularValue = string | number | null;
export type TabularRows = readonly (readonly TabularValue[])[];

export type RowOrigins = readonly (number | null)[];

export interface TabularDocument<Format extends TabularFormat = TabularFormat> {
  readonly path: string;
  readonly columns: readonly TabularColumn[];
  readonly rows: TabularRows;
  readonly format: Format;
  readonly source: string;
  readonly sourceBytes: number;
  readonly wrapper?: string;
}

export interface TabularParseLimits {
  readonly maxFileBytes: number;
  readonly maxColumns: number;
}

export interface TabularParseOptions {
  readonly rejectErrorDocument?: boolean;
  readonly rowProperty?: string;
  readonly emptyColumns?: readonly TabularColumn[];
}

export type DataFileErrorCode = 'format' | 'encoding' | 'limit' | 'source-changed' | 'ownership' | 'io';

const FORMAT_EXTENSIONS: Record<string, DataFileFormat> = { csv: 'csv', json: 'json' };

export function dataFileFormat(path: string): DataFileFormat | undefined {
  const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();

  return extension ? FORMAT_EXTENSIONS[extension] : undefined;
}

export const dataFileLabel = (path: string): string => dataFileFormat(path)?.toUpperCase() ?? 'Data file';

export class DataFileError extends Error {
  public constructor(public readonly path: string, public readonly code: DataFileErrorCode, message: string) {
    super(`${dataFileLabel(path)} ${path}: ${message}`);
    this.name = 'DataFileError';
  }
}

export const columnNames = (columns: readonly TabularColumn[]): string[] => columns.map(column => column.name);

export const textColumns = (names: readonly string[]): TabularColumn[] => names.map(name => ({ name, type: 'TEXT' }));
