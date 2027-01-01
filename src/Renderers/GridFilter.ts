import { cellText } from './GridHierarchy';
import type { GridRow, GridTree } from './GridHierarchy';

export type GridFilters = ReadonlyMap<string, string>;
type FieldText = (row: GridRow, column: string) => string | undefined;

export function visibleCellText(row: GridRow, column: string, preserveText: boolean, fieldText?: FieldText): string {
  return fieldText?.(row, column) ?? cellText(row[column], column, preserveText);
}

export function matchesFilters(row: GridRow, filters: GridFilters, preserveText: boolean, fieldText?: FieldText): boolean {
  for (const [column, text] of filters) {
    if (!visibleCellText(row, column, preserveText, fieldText).toLowerCase().includes(text)) return false;
  }

  return true;
}

export function treeFilterMatches(tree: GridTree, filters: GridFilters, preserveText: boolean): Set<GridRow> {
  const kept = new Set<GridRow>();

  for (const row of tree.order) {
    if (!matchesFilters(row, filters, preserveText)) continue;

    for (let node = tree.nodes.get(row); node && !kept.has(node.row); node = node.parent) kept.add(node.row);
  }

  return kept;
}
