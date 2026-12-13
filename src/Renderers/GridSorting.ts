import { formatUnknownValue, toFiniteNumber } from '../utils/ResultFormatUtils';

export interface SortKey {
  empty: boolean;
  num: number | null;
  str: string;
}

export function toSortableNumber(value: unknown): number | null {
  const time = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;

  return toFiniteNumber(value) ?? (Number.isNaN(time) ? null : time);
}

export function buildSortKey(value: unknown): SortKey {
  if (value === null || value === undefined || value === '') return { empty: true, num: null, str: '' };

  return { empty: false, num: toSortableNumber(value), str: formatUnknownValue(value) };
}

export function compareSortKeys(left: SortKey, right: SortKey, collator: Intl.Collator): number {
  if (left.empty && right.empty) return 0;
  if (left.empty) return 1;
  if (right.empty) return -1;
  if (left.num !== null && right.num !== null) return left.num - right.num;

  return collator.compare(left.str, right.str);
}

export const sortCollator = (): Intl.Collator => new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
