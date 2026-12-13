import type { SqlParameter } from '../Database/QueryValues';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function toSqlParameter(value: unknown): SqlParameter {
  if (typeof value === 'string' || typeof value === 'number' || value === null || value instanceof Uint8Array) return value;

  return typeof value === 'boolean' ? Number(value) : null;
}

export function toSqlParameters(values: readonly unknown[]): SqlParameter[] {
  return values.map(toSqlParameter);
}
