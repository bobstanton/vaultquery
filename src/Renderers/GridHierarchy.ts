import { parseColumnList } from '../utils/ConfigParsingUtils';
import { formatDisplayValue, formatUnknownValue } from '../utils/ResultFormatUtils';

export type GridRow = Record<string, unknown>;

export type GridHierarchy = { kind: 'group'; columns: string[] } | { kind: 'tree'; id: string; parent: string };

export interface TreeNode {
  row: GridRow;
  key: string;
  depth: number;
  parent?: TreeNode;
  hasChildren: boolean;
}

export interface GridTree {
  order: GridRow[];
  maxDepth: number;
  nodes: Map<GridRow, TreeNode>;
}

export class GridConfigError extends Error {}

export function readGridHierarchy(options: Record<string, unknown> | undefined, columns: readonly string[]): GridHierarchy | undefined {
  const group = parseColumnList(options?.group, columns);
  const tree = parseColumnList(options?.tree, columns);
  const hierarchy: GridHierarchy | undefined = group.length ? { kind: 'group', columns: group } : tree.length === 2 ? { kind: 'tree', id: tree[0], parent: tree[1] } : undefined;
  const hidden = hierarchyColumns(hierarchy);

  return columns.every(column => hidden.has(column)) ? undefined : hierarchy;
}

export function hierarchyColumns(hierarchy: GridHierarchy | undefined): Set<string> {
  if (!hierarchy) return new Set();

  return new Set(hierarchy.kind === 'group' ? hierarchy.columns : [hierarchy.id, hierarchy.parent]);
}

export const valueKey = (value: unknown): string => formatUnknownValue(value);

export const cellText = (value: unknown, column: string, preserveText: boolean): string => formatDisplayValue(value, column, preserveText);

export function buildTree(rows: readonly GridRow[], id: string, parent: string): GridTree {
  const byKey = new Map<string, GridRow>();

  for (const row of rows) {
    const key = valueKey(row[id]);

    if (!key) throw new GridConfigError(`tree: every row needs a ${id}.`);

    if (byKey.has(key)) throw new GridConfigError(`tree: ${id} ${key} appears more than once.`);
    byKey.set(key, row);
  }

  const children = new Map<string, GridRow[]>();
  const roots: GridRow[] = [];

  for (const row of rows) {
    const parentKey = valueKey(row[parent]);

    if (!byKey.has(parentKey)) roots.push(row);
    else {
      const siblings = children.get(parentKey);

      if (siblings) siblings.push(row);
      else children.set(parentKey, [row]);
    }
  }

  const order: GridRow[] = [];
  const nodes = new Map<GridRow, TreeNode>();
  const stack: { row: GridRow; parent?: TreeNode }[] = roots.map(row => ({ row })).reverse();

  let maxDepth = 0;

  while (stack.length) {
    const current = stack.pop();

    if (!current) break;
    const { row, parent: parentNode } = current;
    const key = valueKey(row[id]);
    const childRows = children.get(key) ?? [];
    const node: TreeNode = { row, key, depth: parentNode ? parentNode.depth + 1 : 0, parent: parentNode, hasChildren: childRows.length > 0 };

    maxDepth = Math.max(maxDepth, node.depth);
    nodes.set(row, node);
    order.push(row);

    for (let index = childRows.length - 1; index >= 0; index--) stack.push({ row: childRows[index], parent: node });
  }

  if (order.length !== rows.length) throw new GridConfigError(`tree: ${parent} values form a loop.`);

  return { order, nodes, maxDepth };
}

export function hiddenDescendants(tree: GridTree, collapsed: ReadonlySet<string>): Set<GridRow> | undefined {
  if (!collapsed.size) return undefined;
  const hidden = new Set<GridRow>();

  for (const { row, parent } of tree.nodes.values()) {
    if (parent && (hidden.has(parent.row) || collapsed.has(parent.key))) hidden.add(row);
  }

  return hidden;
}

export function firstPositions(rows: readonly GridRow[], columns: readonly string[]): Map<string, number> {
  const positions = new Map<string, number>();

  rows.forEach((row, index) => {
    let key = '';

    for (const [level, column] of columns.entries()) {
      key += (level ? ':|:' : '') + valueKey(row[column]);

      if (!positions.has(key)) positions.set(key, index);
    }
  });

  return positions;
}
