import type { QueryExecResult } from 'sql.js';

// Keep the public value contract independent of the driver's type package.
export type QueryValue = string | number | boolean | null | Uint8Array;
export type SqlParameter = number | string | Uint8Array | null;
export type QueryRow = Record<string, QueryValue>;

export function queryRowBytes(values: readonly unknown[]): number {
  return values.reduce<number>((total, value) => total + (
    typeof value === 'string' ? value.length * 2 : value instanceof Uint8Array ? value.byteLength : 8
  ), 0);
}

export function textValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function numberValue(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

export function nullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

interface ColumnTypes {
  text: string;
  number: number;
  nullableText: string | null;
  nullableNumber: number | null;
}

export type ColumnKind = keyof ColumnTypes;
export type ColumnSchema = Readonly<Record<string, ColumnKind>>;
export type RowOf<S extends ColumnSchema> = { -readonly [K in keyof S]: ColumnTypes[S[K]] };

function readColumn(kind: ColumnKind, key: string, value: unknown): string | number | null {
  if (value == null && (kind === 'nullableText' || kind === 'nullableNumber')) return null;
  if (typeof value === 'string' && (kind === 'text' || kind === 'nullableText')) return value;
  if (typeof value === 'number' && (kind === 'number' || kind === 'nullableNumber')) return value;

  throw new TypeError(`Expected ${kind} in column "${key}".`);
}

type DecodedRow = Record<string, string | number | null>;

function populateRecord<S extends ColumnSchema>(row: DecodedRow, schema: S, record: Readonly<Record<string, unknown>>): asserts row is RowOf<S> {
  for (const key in schema) row[key] = readColumn(schema[key], key, record[key]);
}

export function readRecord<const S extends ColumnSchema>(record: Readonly<Record<string, unknown>>, schema: S): RowOf<S> {
  const row = {};

  populateRecord(row, schema, record);

  return row;
}

export function readRows<const S extends ColumnSchema>(result: QueryExecResult | undefined, schema: S): RowOf<S>[] {
  if (!result) return [];
  const indexes = new Map(result.columns.map((name, index) => [name, index]));
  const columns = Object.entries(schema).map(([key, kind]) => ({ key, kind, index: indexes.get(key) }));

  function populateRow(row: DecodedRow, values: readonly unknown[]): asserts row is RowOf<S> {
    for (const { key, kind, index } of columns) row[key] = readColumn(kind, key, index === undefined ? undefined : values[index]);
  }

  return result.values.map(values => {
    const row = {};

    populateRow(row, values);

    return row;
  });
}

export function isOneOf<const T extends readonly unknown[]>(options: T, value: unknown): value is T[number] {
  return options.some(option => option === value);
}
