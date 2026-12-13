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
