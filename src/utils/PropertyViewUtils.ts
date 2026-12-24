export interface PropertyColumn {
  columnName: string;
  keys: string[];
}

export function getPropertyColumns(propertyKeys: string[]): PropertyColumn[] {
  const columns = new Map<string, PropertyColumn>();

  for (const key of propertyKeys) {
    const columnName = key.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase() || 'property';
    const existing = columns.get(columnName);

    if (existing) existing.keys.push(key);
    else columns.set(columnName, { columnName, keys: [key] });
  }

  return Array.from(columns.values());
}

export function propertyViewKey(columns: PropertyColumn[], columnName: string): string {
  const keys = columns.find(column => column.columnName === columnName)?.keys;

  if (!keys || keys.length !== 1) {
    throw new Error(`Property column "${columnName}" has no unique frontmatter key. Write to properties using the exact key instead.`);
  }

  return keys[0];
}

export function selectPropertyViewKeys(usage: Array<{ key: string; notes: number }>, maxColumns: number): { keys: string[]; omittedColumns: number } {
  const keys = usage.map(({ key }) => key);
  const columns = getPropertyColumns(keys);

  if (columns.length <= maxColumns) {
    return { keys, omittedColumns: 0 };
  }

  const notesByKey = new Map(usage.map(({ key, notes }) => [key, notes]));
  const columnNotes = (column: PropertyColumn) => column.keys.reduce((sum, key) => sum + (notesByKey.get(key) ?? 0), 0);
  const kept = [...columns]
    .sort((a, b) => columnNotes(b) - columnNotes(a) || a.columnName.localeCompare(b.columnName))
    .slice(0, maxColumns);
  const keptKeys = new Set(kept.flatMap(column => column.keys));

  return { keys: keys.filter(key => keptKeys.has(key)), omittedColumns: columns.length - maxColumns };
}
