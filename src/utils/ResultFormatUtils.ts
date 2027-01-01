import { csvField } from './CsvField';
import { MarkdownTableUtils } from './MarkdownTableUtils';

export function assertTextResults(results: readonly Record<string, unknown>[]): void {
  if (results.some(row => Object.values(row).some(value => value instanceof Uint8Array))) {
    throw new Error('Binary values require an explicit SQL conversion such as hex(content) for text output.');
  }
}

export function scalarFromResults(results: Record<string, unknown>[]): string {
  const firstRow = results[0];

  if (!firstRow) {
    return '';
  }

  return formatUnknownValue(Object.values(firstRow)[0]);
}

export function formatUnknownValue(value: unknown): string {
  if (value == null) return '';
  if (value instanceof Uint8Array) return `[Binary: ${value.byteLength} bytes]`;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (typeof value === 'symbol') return String(value);
  if (typeof value === 'function') return '[Function]';

  try {
    const json = JSON.stringify(value);

    return json ?? '';
  }
  catch {
    return Object.prototype.toString.call(value);
  }
}

export function toFiniteNumber(value: unknown): number | undefined {
  const number = typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string' && value.trim() ? Number(value) : NaN;

  return Number.isFinite(number) ? number : undefined;
}

export const epochMilliseconds = (value: number): number => Math.abs(value) < 10_000_000_000 ? value * 1000 : value;

export function checkedValue(value: unknown): boolean {
  if (typeof value === 'string') value = value.trim().toLowerCase();

  return value === true || value === 1 || value === 'true' || value === '1';
}

export interface ResultColumnOptions {
  columns?: readonly string[];
  preserveText?: boolean;
}

export interface MarkdownFormatOptions extends ResultColumnOptions {
  columns?: string[];
  emptyColumns?: string;
  formatValues?: boolean;
  escapeColumnNames?: boolean;
}

export function resultColumns(results: Record<string, unknown>[], options: ResultColumnOptions = {}): string[] {
  if (results.length === 0) {
    return [];
  }

  if (options.columns) return [...options.columns];

  return Object.keys(results[0]).filter(column => !column.startsWith('_'));
}

export function formatResultsAsMarkdown(results: Record<string, unknown>[], options: MarkdownFormatOptions = {}): string {
  assertTextResults(results);

  if (results.length === 0) {
    return '';
  }

  const visibleColumns = resultColumns(results, options);

  if (visibleColumns.length === 0) {
    return options.emptyColumns ?? '';
  }

  return [...markdownHeaderLines(visibleColumns, options),
    ...results.map(row => markdownRowLine(row, visibleColumns, options))].join('\n');
}

export function markdownHeaderLines(columns: readonly string[], options: MarkdownFormatOptions = {}): [string, string] {
  return [
    '| ' + columns.map(column => (options.escapeColumnNames
      ? column.replace(/&/g, '&amp;').replace(/([\\|`*_[\]<>])/g, '\\$1') : column).replace(/\r\n?|\n/g, '<br>')).join(' | ') + ' |',
    '| ' + columns.map(() => '---').join(' | ') + ' |',
  ];
}

export function markdownRowLine(row: Record<string, unknown>, columns: readonly string[], options: MarkdownFormatOptions = {}): string {
  const cells = columns.map(column => {
    const value = row[column];

    if (value == null) return '';

    const str = options.formatValues === true
      ? formatDisplayValue(value, column, options.preserveText)
      : formatUnknownValue(value);

    return MarkdownTableUtils.escapeTableCell(str);
  });

  return '| ' + cells.join(' | ') + ' |';
}

export function formatResultsAsDelimited(results: Record<string, unknown>[], delimiter: ',' | '\t', options: ResultColumnOptions = {}): string {
  assertTextResults(results);

  if (results.length === 0) {
    return '';
  }

  const columns = resultColumns(results, options);

  return [delimitedHeaderLine(columns, delimiter, options),
    ...results.map(row => delimitedRowLine(row, columns, delimiter, options))].join('\n');
}

export function delimitedHeaderLine(columns: readonly string[], delimiter: ',' | '\t', options: ResultColumnOptions = {}): string {
  return columns.map(column => escapeDelimitedCell(column, delimiter, columns.length, options.preserveText)).join(delimiter);
}

export function delimitedRowLine(row: Record<string, unknown>, columns: readonly string[], delimiter: ',' | '\t', options: ResultColumnOptions = { }): string {
  return columns.map(column => escapeDelimitedCell(row[column], delimiter, columns.length, options.preserveText)).join(delimiter);
}

function escapeDelimitedCell(value: unknown, delimiter: ',' | '\t', width: number, preserveText = false): string {
  const valueText = formatUnknownValue(value);
  const str = preserveText && delimiter === ',' ? valueText : valueText.replace(/\r?\n/g, ' ');

  if (delimiter === '\t') {
    return str.replace(/\t/g, ' ');
  }

  return csvField(str, width);
}

export const DATE_COLUMN_FORMATTERS: ReadonlyMap<string, (value: unknown) => string> = new Map([
  ...['created', 'modified'].map(name => [name, (value: unknown) => formatTimestampValue(value, 'milliseconds')] as const),
  ...['due_date', 'scheduled_date', 'start_date', 'created_date', 'done_date', 'cancelled_date']
    .map(name => [name, (value: unknown) => formatIsoDateString(formatUnknownValue(value))] as const),
]);

export function formatDisplayValue(value: unknown, column: string, preserveText = false): string {
  if (value == null || value === '') return '';
  if (preserveText || value instanceof Uint8Array) return formatUnknownValue(value);

  return DATE_COLUMN_FORMATTERS.get(column)?.(value) ?? formatUnknownValue(value);
}

export function formatTimestampValue(value: unknown, unit: 'auto' | 'milliseconds' = 'auto'): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();

    if (!/^\d+$/.test(trimmed)) {
      return trimmed;
    }
  }

  const timestamp = Number(value);

  if (!Number.isFinite(timestamp)) {
    return 'N/A';
  }

  const date = new Date(unit === 'milliseconds' ? timestamp : epochMilliseconds(timestamp));

  if (isNaN(date.getTime())) {
    return 'Invalid Date';
  }

  return date.toLocaleString();
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);

  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

export function formatIsoDateString(dateStr: string): string {
  return isValidIsoDate(dateStr) ? new Date(dateStr).toLocaleDateString(undefined, { timeZone: 'UTC' }) : dateStr;
}

export function decimalPlaces(value: number): number {
  const [mantissa, exponent] = String(value).split('e');

  return Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent ?? 0));
}
