import { cellText } from './GridHierarchy';
import type { GridRow, GridTree } from './GridHierarchy';

export type GridFilters = ReadonlyMap<string, string>;

export function matchesFilters(row: GridRow, filters: GridFilters, preserveText: boolean): boolean {
  for (const [column, text] of filters) {
    if (!cellText(row[column], column, preserveText).toLowerCase().includes(text)) return false;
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
