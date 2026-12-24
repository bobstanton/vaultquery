import type { Database, SqlJsStatic } from 'sql.js';
import type { AttachedDatabaseSchema } from './AttachedDatabaseTypes';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { readRows } from './QueryValues';

export function assertSQLiteHeader(data: ArrayBuffer): void {
  const header = new Uint8Array(data, 0, Math.min(16, data.byteLength));

  if (String.fromCharCode(...header) !== 'SQLite format 3\0') throw new Error('Expected a standalone SQLite database.');
}

export function inspectDatabase(sqlite: SqlJsStatic, data: ArrayBuffer): AttachedDatabaseSchema[] {
  assertSQLiteHeader(data);
  const db = new sqlite.Database(new Uint8Array(data));

  try {
    return databaseSchema(db);
  } finally {
    db.close();
  }
}

export interface BrowserTable extends AttachedDatabaseSchema {
  columns: {
    name: string;
    type: string;
    primaryKey: number;
    notNull: boolean;
    defaultValue: string | null;
    references: string[];
  }[];
}

export function databaseSchema(db: Database): BrowserTable[] {
  db.run('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;');
  if (db.exec('PRAGMA quick_check(1)')[0]?.values[0]?.[0] !== 'ok') throw new Error('SQLite integrity check failed.');
  const objects = readRows(db.exec("SELECT name, type FROM sqlite_schema WHERE type IN ('table','view') AND name NOT GLOB 'sqlite_*' ORDER BY name")[0], { name: 'text', type: 'text' });

  return objects.map(({ name, type }): BrowserTable => {
    const table = quoteIdentifier(name);
    const keys = readRows(db.exec('PRAGMA foreign_key_list(' + table + ')')[0], { from: 'text', table: 'text', to: 'nullableText' });
    const columns = readRows(db.exec('PRAGMA table_xinfo(' + table + ')')[0], {
      name: 'text', type: 'text', pk: 'number', notnull: 'number', dflt_value: 'nullableText', hidden: 'number',
    }).filter(column => column.hidden !== 1).map(column => ({
      name: column.name, type: column.type, primaryKey: column.pk, notNull: Boolean(column.notnull), defaultValue: column.dflt_value,
      references: keys.filter(key => key.from === column.name).map(key => key.table + (key.to ? '.' + key.to : '')),
    }));
    const indexes = db.exec('PRAGMA index_list(' + table + ')')[0]?.values.map(row => {
      const index = String(row[1]);
      const fields = db.exec('PRAGMA index_info(' + quoteIdentifier(index) + ')')[0]?.values ?? [];

      return { name: index, unique: row[2] === 1, columns: fields.map(field => String(field[2] ?? '')) };
    }) ?? [];

    return { name, type: type === 'view' ? 'view' : 'table', columns, indexes };
  });
}
