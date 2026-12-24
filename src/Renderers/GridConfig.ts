import { parseBooleanOption, parseColumnAlignments, parseColumnList, parseList, resolveColumn } from '../utils/ConfigParsingUtils';
import { hierarchyColumns, readGridHierarchy } from './GridHierarchy';
import type { GridHierarchy } from './GridHierarchy';
import { readTotals } from './GridTotals';
import type { TotalSpec } from './GridTotals';

export interface GridConfig {
  hierarchy?: GridHierarchy;
  totals: TotalSpec[];
  pin: string[];
  widths: Record<string, number>;
  alignment?: ReturnType<typeof parseColumnAlignments>;
  filters: boolean;
  shown: string[];
  preserveText: boolean;
}

export function readGridConfig(options: Record<string, unknown> | undefined, fields: readonly string[], preserveText: boolean): GridConfig {
  const hierarchy = readGridHierarchy(options, fields);
  const hidden = hierarchyColumns(hierarchy);
  const shown = fields.filter(field => !hidden.has(field));
  const pin = parseColumnList(options?.pin, shown);

  return { hierarchy, totals: readTotals(options?.totals, shown), pin: pin.length < shown.length ? pin : [], widths: readWidths(options?.widths, shown),
    alignment: parseColumnAlignments(options?.alignment), filters: parseBooleanOption(options?.filters) ?? false, shown, preserveText };
}

function readWidths(value: unknown, fields: readonly string[]): Record<string, number> {
  const widths: Record<string, number> = {};

  Object.setPrototypeOf(widths, null);

  for (const entry of parseList(value)) {
    const separator = entry.lastIndexOf('=');
    const column = resolveColumn(entry.slice(0, separator).trim(), fields);
    const width = Number(entry.slice(separator + 1).trim());

    if (column !== undefined && separator > 0 && Number.isInteger(width) && width > 0) widths[column] = width;
  }

  return widths;
}

export const needsDataView = (config: GridConfig): boolean => Boolean(config.hierarchy) || config.totals.length > 0 || config.filters;
