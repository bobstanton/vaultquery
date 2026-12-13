import type { Aggregator } from 'slickgrid';
import { parseEnumOption, parseList, resolveColumn } from '../utils/ConfigParsingUtils';
import { decimalPlaces, toFiniteNumber } from '../utils/ResultFormatUtils';
import { escapeHTML } from '../utils/StringUtils';
import { cellText } from './GridHierarchy';
import type { GridRow } from './GridHierarchy';
import { buildSortKey, compareSortKeys, sortCollator } from './GridSorting';

export type TotalFunction = 'count' | 'sum' | 'avg' | 'min' | 'max';

export type TotalSpec = { fn: 'count'; column?: string } | { fn: Exclude<TotalFunction, 'count'>; column: string };

export interface TotalCell {
  fn: TotalFunction;
  value: string;
}

const FUNCTIONS: readonly TotalFunction[] = ['count', 'sum', 'avg', 'min', 'max'];

export function readTotals(value: unknown, shown: readonly string[]): TotalSpec[] {
  const specs: TotalSpec[] = [];

  for (const item of parseList(value)) {
    const [, name, argument] = /^(\w+)\s*(?:\(\s*(.*?)\s*\))?$/.exec(item) ?? [];
    const fn = parseEnumOption(name, FUNCTIONS);
    const column = argument ? resolveColumn(argument, shown) : undefined;

    if (!fn || specs.some(spec => spec.fn === fn && spec.column === column)) continue;
    if (column !== undefined) specs.push({ fn, column });
    else if (fn === 'count' && !argument) specs.push({ fn });
  }

  return specs;
}

const collator = sortCollator();

class Total {
  private count = 0;
  private sum = 0;
  private decimals = 0;
  private extreme?: { value: unknown; key: ReturnType<typeof buildSortKey> };

  constructor(readonly spec: TotalSpec) {}

  add(row: GridRow): void {
    const { fn, column } = this.spec;

    if (column === undefined) {
      this.count++;

      return;
    }

    const value = row[column];

    if (value === null || value === undefined || value === '') return;

    if (fn === 'count') this.count++;
    else if (fn === 'sum' || fn === 'avg') {
      const number = toFiniteNumber(value);

      if (number === undefined) return;
      this.sum += number;
      this.count++;
      if (!Number.isInteger(number)) this.decimals = Math.max(this.decimals, decimalPlaces(number));
    } else {
      const key = buildSortKey(value);
      const sign = fn === 'min' ? 1 : -1;

      if (!this.extreme || sign * compareSortKeys(key, this.extreme.key, collator) < 0) this.extreme = { value, key };
    }
  }

  result(preserveText: boolean): string {
    const { fn, column } = this.spec;

    if (fn === 'count') return String(this.count);
    if (fn === 'min' || fn === 'max') return this.extreme ? cellText(this.extreme.value, column, preserveText) : '';
    if (!this.count) return '';
    const value = fn === 'sum' ? this.sum : this.sum / this.count;
    const precision = this.decimals + (fn === 'avg' ? 2 : 0);

    return String(precision > 100 ? value : Number(value.toFixed(precision)));
  }
}

export function computeTotal(rows: readonly GridRow[], spec: TotalSpec, preserveText: boolean): string {
  const total = new Total(spec);

  for (const row of rows) total.add(row);

  return total.result(preserveText);
}

function totalCells(totals: readonly Total[], firstColumn: string, preserveText: boolean): Map<string, TotalCell[]> {
  const cells = new Map<string, TotalCell[]>();

  for (const total of totals) {
    const column = total.spec.column ?? firstColumn;
    const value = total.result(preserveText);

    if (!value) continue;
    const entries = cells.get(column) ?? [];

    entries.push({ fn: total.spec.fn, value });
    cells.set(column, entries);
  }

  return cells;
}

export function totalsByColumn(rows: readonly GridRow[], specs: readonly TotalSpec[], firstColumn: string, preserveText: boolean, include?: (row: GridRow) => boolean): Map<string, TotalCell[]> {
  const totals = specs.map(spec => new Total(spec));

  for (const row of rows) {
    if (include && !include(row)) continue;
    for (const total of totals) total.add(row);
  }

  return totalCells(totals, firstColumn, preserveText);
}

export function totalsHtml(cells: readonly TotalCell[] | undefined): string {
  return (cells ?? []).map(cell => `<span class="vaultquery-total"><span class="vaultquery-total-label">${cell.fn}</span>${escapeHTML(cell.value)}</span>`).join('');
}

export class GroupTotalsAggregator implements Aggregator {
  field = '';
  type = 'vaultquery';
  private totals: Total[] = [];

  constructor(private readonly specs: readonly TotalSpec[], private readonly firstColumn: string, private readonly preserveText: boolean) {}

  init(): void {
    this.totals = this.specs.map(spec => new Total(spec));
  }

  accumulate(item: GridRow): void {
    for (const total of this.totals) total.add(item);
  }

  storeResult(totals: { vaultquery?: Map<string, TotalCell[]> }): void {
    totals.vaultquery = totalCells(this.totals, this.firstColumn, this.preserveText);
  }
}
