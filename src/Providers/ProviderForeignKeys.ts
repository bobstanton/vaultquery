import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { isRecord } from '../utils/TypeGuards';
import type { ProviderForeignKeyDefinition, ProviderIndexDefinition } from './TableProviderTypes';

export class ProviderForeignKeyError extends Error {}

interface KeyTable {
  name: string;
  columns: readonly { name: string }[];
  primaryKey?: string[];
  indexes?: ProviderIndexDefinition[];
  foreignKeys?: ProviderForeignKeyDefinition[];
}

function columnList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(name => typeof name === 'string' && name.length > 0)
    && new Set(value).size === value.length;
}

export function isForeignKeyList(value: unknown): value is ProviderForeignKeyDefinition[] {
  return Array.isArray(value) && value.every(key => isRecord(key) && columnList(key.columns)
    && isRecord(key.references) && typeof key.references.table === 'string' && columnList(key.references.columns)
    && key.columns.length === key.references.columns.length);
}

export function providerForeignKeys(table: KeyTable, tables: readonly KeyTable[], storage: (name: string) => string = name => name): string[] {
  if (table.foreignKeys === undefined) return [];
  if (!isForeignKeyList(table.foreignKeys)) throw new ProviderForeignKeyError(`Invalid foreign key columns on ${table.name}.`);

  return table.foreignKeys.map(({ columns, references }) => {
    const parent = tables.find(item => item.name === references.table);
    const label = `Foreign key from ${table.name} to ${references.table}`;

    if (!parent) throw new ProviderForeignKeyError(`${label} requires a parent table in the same provider and definition.`);

    if (columns.some(name => !table.columns.some(column => column.name === name))
      || references.columns.some(name => !parent.columns.some(column => column.name === name))) {
      throw new ProviderForeignKeyError(`${label} references an unknown column.`);
    }

    const matches = (names?: string[]) => names?.length === references.columns.length && names.every((name, i) => name === references.columns[i]);

    if (!matches(parent.primaryKey) && !parent.indexes?.some(index => index.unique === true && !index.noCase && matches(index.columns))) {
      throw new ProviderForeignKeyError(`${label} must reference a primary key or a unique index with default collation in column order.`);
    }

    return `FOREIGN KEY (${columns.map(quoteIdentifier).join(', ')}) REFERENCES ${quoteIdentifier(storage(parent.name))} (${references.columns.map(quoteIdentifier).join(', ')}) DEFERRABLE INITIALLY DEFERRED`;
  });
}
