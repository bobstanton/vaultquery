import { discoverArrays, uniqueViewNames } from './JsonViews';
import { validateCsvHeaders } from './CsvCodec';
import { checkDataFileSize, dataFileUtf8ByteLength } from './TabularLimits';
import { DataFileError } from './TabularTypes';
import type { PreviewResult } from '../Services/PreviewService';
import type { JsonArrayView, JsonFormat, RowOrigins, TabularColumn, TabularColumnType, TabularDocument, TabularParseLimits, TabularParseOptions, TabularRows, TabularValue } from './TabularTypes';

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function isJsonValue(value: unknown): value is JsonValue {
  if (typeof value === 'number') return Number.isFinite(value);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.every(isJsonValue);

  return typeof value === 'object' && Object.values(value).every(isJsonValue);
}

function parseJsonText(text: string): JsonValue {
  const parsed: unknown = JSON.parse(text);

  if (!isJsonValue(parsed)) throw new Error('JSON numbers must be finite.');

  return parsed;
}

function widen(current: TabularColumnType | undefined, next: TabularColumnType): TabularColumnType {
  if (current === undefined || current === next) return next;
  if ((current === 'INTEGER' && next === 'REAL') || (current === 'REAL' && next === 'INTEGER')) return 'REAL';

  return 'JSON';
}

function valueType(value: JsonValue): TabularColumnType {
  if (typeof value === 'boolean') return 'BOOLEAN';
  if (typeof value === 'number') return Number.isSafeInteger(value) ? 'INTEGER' : 'REAL';
  if (typeof value === 'string') return 'TEXT';

  return 'JSON';
}

function storedValue(value: JsonValue | undefined, type: TabularColumnType, path: string): TabularValue {
  if (value === undefined || value === null) return null;

  if (type === 'JSON') return JSON.stringify(value);
  if (type === 'TEXT') return typeof value === 'string' ? value : JSON.stringify(value);
  if (type === 'BOOLEAN') return value === true ? 1 : 0;

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DataFileError(path, 'format', 'Numbers must be finite; NaN and Infinity are not valid JSON.');
  }

  return value;
}

function parseSource(source: string, path: string): JsonValue {
  try {
    return parseJsonText(source);
  }
  catch (error) {
    throw new DataFileError(path, 'format', error instanceof Error ? error.message : String(error));
  }
}

const isRecord = (value: JsonValue): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);

export function jsonProperty(root: JsonValue, path: string): JsonValue | undefined {
  let value: JsonValue = root;
  const keys = isRecord(root) && Object.prototype.hasOwnProperty.call(root, path) ? [path] : path.split('.');

  for (const key of keys) {
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) return undefined;
    if (Array.isArray(value)) value = key === 'length' ? value.length : value[Number(key)];
    else value = value[key];
  }

  return value;
}

function selectRows(root: JsonValue, path: string, rowProperty?: string): { rows: JsonValue[]; property: string | null; single?: boolean } {
  if (rowProperty !== undefined) {
    const selected = jsonProperty(root, rowProperty);

    if (Array.isArray(selected)) return { rows: selected, property: rowProperty };
    if (selected && isRecord(selected)) return { rows: [selected], property: rowProperty, single: true };

    throw new DataFileError(path, 'format', `Property "${rowProperty}" must contain an object or an array of rows.`);
  }

  if (Array.isArray(root)) return { rows: root, property: null };

  if (isRecord(root)) {
    const arrays = Object.entries(root).filter((entry): entry is [string, JsonValue[]] => Array.isArray(entry[1]));

    if (arrays.length === 1) return { rows: arrays[0][1], property: arrays[0][0] };

    return { rows: [root], property: null, single: true };
  }

  throw new DataFileError(path, 'format', 'A JSON table needs an array of rows, or an object.');
}

function detectIndent(source: string): string {
  const match = /[[{]\s*?\r?\n([ \t]+)/.exec(source);

  return match ? match[1] : '';
}

/** Whether a whole-number literal is past 2^53, where JSON.parse rounds it. Any such literal has at least 16 digits. */
function hasUnsafeIntegers(source: string): boolean {
  if (!/\d{16}/.test(source)) return false;
  const numbers = source.replace(/"(?:[^"\\]|\\.)*"/g, '""').match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? [];

  return numbers.some(literal => /^-?\d+$/.test(literal) && !Number.isSafeInteger(Number(literal)));
}

export function readJsonRows(source: string, path: string, { rowProperty, rejectErrorDocument }: TabularParseOptions) {
  const root = parseSource(source.startsWith('\ufeff') ? source.slice(1) : source, path);

  if (rejectErrorDocument && rowProperty === undefined && isRecord(root)) {
    const keys = Object.keys(root);

    if (keys.length === 1 && /^errors?$/.test(keys[0])) throw new Error('The endpoint returned a JSON error document.');
  }

  return { root, ...selectRows(root, path, rowProperty) };
}

export function parseJson(source: string, path: string, limits: TabularParseLimits, options: TabularParseOptions): TabularDocument<JsonFormat> {
  const { rowProperty, emptyColumns } = options;
  const sourceBytes = dataFileUtf8ByteLength(source, path);

  checkDataFileSize(path, sourceBytes, limits);
  const { root, rows, property, single } = readJsonRows(source, path, options);
  const document = jsonDocument(rows, path, limits, emptyColumns, source, sourceBytes, property, single);

  if (rowProperty === undefined && property !== null && isRecord(root) && rows.length) {
    const siblings = Object.fromEntries(Object.entries(root).filter(([key, value]) => key !== property && isRecord(value)));
    const arrays = discoverArrays([siblings], false, limits.maxColumns);

    if (arrays.length && document.columns.length < limits.maxColumns) {
      const views = [...document.format.arrays ?? [], ...arrays.map(view => ({ ...view, wrapper: true }))];

      return { ...document, wrapper: JSON.stringify(siblings), format: { ...document.format, arrays: uniqueViewNames(views) } };
    }
  }

  return document;
}

export function pagedJsonDocument(rows: JsonValue[], path: string, limits: TabularParseLimits, emptyColumns?: readonly TabularColumn[]): TabularDocument<JsonFormat> {
  const source = JSON.stringify(rows);
  const bytes = dataFileUtf8ByteLength(source, path);

  checkDataFileSize(path, bytes, limits);

  return jsonDocument(rows, path, limits, emptyColumns, source, bytes, null);
}

function jsonDocument(entries: JsonValue[], path: string, limits: TabularParseLimits, emptyColumns: readonly TabularColumn[] | undefined, source: string, sourceBytes: number, property: string | null, single = false): TabularDocument<JsonFormat> {
  const bom = source.startsWith('\ufeff');
  const input = bom ? source.slice(1) : source;
  const scalarRows = entries.every(entry => !isRecord(entry));
  const types = new Map<string, TabularColumnType>();
  const names = new Set<string>();

  const observe = (key: string, value: JsonValue): void => {
    names.add(key);
    if (value !== null) types.set(key, widen(types.get(key), valueType(value)));
  };

  for (const entry of entries) {
    if (scalarRows) { observe('value', entry); continue; }
    if (!isRecord(entry)) throw new DataFileError(path, 'format', 'Rows must either all be objects or all be scalars.');

    for (const [key, value] of Object.entries(entry)) {
      observe(key, value);
    }

    if (names.size > limits.maxColumns) throw new DataFileError(path, 'format', `A table is limited to ${limits.maxColumns} columns.`);
  }

  const order = [...names];
  const empty = entries.length === 0;

  if (!order.length && !(empty && emptyColumns?.length)) {
    throw new DataFileError(path, 'format', empty && emptyColumns ? 'The JSON array has no rows.' : 'The JSON array contains no columns.');
  }

  if (order.length) validateCsvHeaders(order, path);
  const columns: TabularColumn[] = order.length ? order.map(name => ({ name, type: types.get(name) ?? 'TEXT' })) : (emptyColumns ?? []).map(column => ({ ...column }));

  const rows = entries.map(entry => columns.map(column => storedValue(isRecord(entry) ? (Object.prototype.hasOwnProperty.call(entry, column.name) ? entry[column.name] : null) : entry, column.type, path)));

  const format: JsonFormat = { kind: 'json', bom, indent: detectIndent(input), newline: input.includes('\r\n') ? '\r\n' : '\n', terminalNewline: input.endsWith('\n'),
    root: property, scalarRows, single, arrays: uniqueViewNames(discoverArrays(entries, scalarRows, limits.maxColumns)), unsafeIntegers: hasUnsafeIntegers(input) };

  return { path, columns, rows, format, source, sourceBytes };
}

export function serializeJson(document: TabularDocument<JsonFormat>, rows: TabularRows, limits: TabularParseLimits, origins: RowOrigins): string {
  const { path, columns, format } = document;

  if (format.unsafeIntegers) throw new DataFileError(path, 'format', 'This file is read-only because writing whole numbers past 2^53 would lose precision.');
  const root = parseSource(format.bom ? document.source.slice(1) : document.source, path);

  if (format.single && rows.length !== 1) throw new DataFileError(path, 'format', 'A single JSON object requires exactly one row.');
  const originals = format.single ? [root] : rowsAt(root, format.root, path);

  const entries = rows.map((row, index): JsonValue => {
    const origin = origins[index] ?? null;
    const stored = origin === null ? undefined : document.rows[origin];
    const original = origin === null || stored === undefined ? undefined : originals[origin];
    const unchanged = (column: number): boolean => stored !== undefined && original !== undefined && stored[column] === row[column];

    if (format.scalarRows) return original !== undefined && unchanged(0) ? original : jsonValue(path, columns[0], row[0]);
    const entry = new Map<string, JsonValue>(original !== undefined && isRecord(original) ? Object.entries(original) : []);

    columns.forEach((column, position) => {
      if (unchanged(position)) return;
      const value = row[position];

      if (value !== null) entry.set(column.name, jsonValue(path, column, value));
      else if (entry.has(column.name)) entry.set(column.name, null);
    });

    return Object.fromEntries(entry);
  });

  const output = format.single ? entries[0] : format.root === null ? entries : { ...(isRecord(root) ? root : {}), [format.root]: entries };
  const text = JSON.stringify(output, null, format.indent) + (format.terminalNewline ? '\n' : '');
  const framed = (format.bom ? '\ufeff' : '') + (format.newline === '\r\n' ? text.replace(/\n/g, '\r\n') : text);

  checkDataFileSize(path, dataFileUtf8ByteLength(framed, path), limits);

  return framed;
}

function jsonValue(path: string, column: TabularColumn, value: TabularValue): JsonValue {
  if (value === null) return null;

  if (column.type === 'JSON') {
    if (typeof value !== 'string') throw new DataFileError(path, 'format', `The ${column.name} column holds JSON text.`);

    if (hasUnsafeIntegers(value)) throw new DataFileError(path, 'format', 'Whole numbers past 2^53 would lose precision.');

    try {
      return parseJsonText(value);
    }
    catch {
      throw new DataFileError(path, 'format', `The ${column.name} column holds JSON text; this value is not valid JSON.`);
    }
  }

  if (column.type === 'BOOLEAN') {
    if (value !== 0 && value !== 1) throw new DataFileError(path, 'format', `The ${column.name} column holds true or false.`);

    return value === 1;
  }

  if (column.type === 'TEXT') {
    if (typeof value !== 'string') throw new DataFileError(path, 'format', `The ${column.name} column holds text.`);

    return value;
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) throw new DataFileError(path, 'format', `The ${column.name} column holds numbers.`);

  return value;
}

function rowsAt(root: JsonValue, property: string | null, path: string): JsonValue[] {
  const rows = property === null ? root : isRecord(root) ? root[property] : undefined;

  if (!Array.isArray(rows)) throw new DataFileError(path, 'source-changed', property === null ? 'The file no longer holds an array of rows.' : `The ${property} property no longer holds the rows.`);

  return rows;
}

function arrayValue(path: string, key: string, old: JsonValue | undefined, next: unknown): JsonValue {
  if (next === null) return null;
  if (typeof next !== 'number' && typeof next !== 'string') throw new DataFileError(path, 'format', 'Array values must be numbers, text or NULL.');

  if (typeof next === 'number' && (!Number.isFinite(next) || (Number.isInteger(next) && !Number.isSafeInteger(next)))) {
    throw new DataFileError(path, 'format', 'This number cannot be stored without losing precision.');
  }

  if (old === undefined || old === null) return next;

  return jsonValue(path, { name: key, type: valueType(old) }, next);
}

export function applyArrayUpdates(path: string, view: JsonArrayView, columns: readonly TabularColumn[], rows: TabularValue[][], preview: PreviewResult): void {
  const [first, ...rest] = view.steps;
  const column = columns.findIndex(field => field.name === first[0]);
  const values = new Map<number, JsonValue>();
  const before = new Map(preview.before.map(row => [row._vq_row_id, row]));
  const invalid = () => new DataFileError(path, 'source-changed', 'The array item changed. Generate a fresh preview.');

  for (const row of preview.after) {
    const original = before.get(row._vq_row_id);

    if (!original || original._vq_parent_id !== row._vq_parent_id || original._vq_index !== row._vq_index) throw invalid();
    const [id, ...indexes] = String(row._vq_row_id).split(':').map(Number);
    const source = rows[id - 1]?.[column];

    if (typeof source !== 'string') throw invalid();
    let value = values.get(id) ?? parseJsonText(source);

    values.set(id, value);

    for (const [depth, keys] of [first.slice(1), ...rest].entries()) {
      for (const key of keys) {
        if (!isRecord(value) || !Object.prototype.hasOwnProperty.call(value, key)) throw invalid();
        value = value[key];
      }

      const index = indexes[depth];

      if (!Array.isArray(value) || index >= value.length) throw invalid();
      const item: JsonValue = value[index];

      if (depth < rest.length) {
        value = item;
        continue;
      }

      if (!view.fields.length) value[index] = arrayValue(path, 'value', item, row.value);
      else {
        if (!isRecord(item)) throw invalid();

        for (const field of view.fields) {
          if (original[field] === row[field]) continue;
          const old = Object.prototype.hasOwnProperty.call(item, field) ? item[field] : undefined;

          Object.defineProperty(item, field, { value: arrayValue(path, field, old, row[field]), enumerable: true, configurable: true, writable: true });
        }
      }
    }
  }

  for (const [id, value] of values) rows[id - 1][column] = JSON.stringify(value);
}
