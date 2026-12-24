import { isForeignKeyList, providerForeignKeys, ProviderForeignKeyError } from './ProviderForeignKeys';
import { withSavepoint, readRows } from '../Database/SqlScopes';
import type { Database, SqlValue } from 'sql.js';
import { storageName } from '../Tabular/JsonViews';
import { dropStatements, insertTabularRows, tabularTableSql, nullableColumn } from '../Tabular/TabularTableLoader';
import { ensureRegistry } from '../Tabular/TabularTableOwnership';
import { DataFileError, isTabularColumn, isTabularFormat } from '../Tabular/TabularTypes';
import { isRecord } from '../utils/TypeGuards';
import { getErrorMessage } from '../utils/ErrorMessages';
import { quoteIdentifier, sqliteIdentifierKey } from '../utils/SqlIdentifierUtils';
import type { ProviderForeignKeyDefinition, ProviderColumnType, ProviderIndexDefinition, ProviderTableSnapshot, ProviderSnapshotMetadata, ProviderTableDefinition } from './TableProviderTypes';
import type { TabularColumn, TabularFormat } from '../Tabular/TabularTypes';

const providerColumnType = (column: TabularColumn): ProviderColumnType => column.type === 'REAL' ? 'REAL' : column.type === 'INTEGER' || column.type === 'BOOLEAN' ? 'INTEGER' : 'TEXT';

export const PROVIDER_SNAPSHOT_REGISTRY = '_vq_provider_snapshots';
export const PROVIDER_SNAPSHOT_REGISTRY_SQL = `CREATE TABLE "_vq_provider_snapshots" (
  table_name TEXT PRIMARY KEY COLLATE NOCASE NOT NULL,
  provider_id TEXT NOT NULL,
  definition_id TEXT NOT NULL,
  source_path TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1)
)`;

export interface ProviderSnapshotOwner {
  table: string;
  providerId: string;
  definitionId: string;
  sourcePath: string;
  fingerprint: string;
}

export interface StoredProviderSnapshot extends ProviderSnapshotOwner, ProviderSnapshotMetadata {
  indexes?: ProviderIndexDefinition[];
  foreignKeys?: ProviderForeignKeyDefinition[];
  columns: TabularColumn[];
  sourceBytes: number;
  maxSnapshotBytes?: number | null;
  rowCount: number;
  format: TabularFormat;
}

const optional = (value: unknown, type: 'string' | 'number'): boolean => value === undefined || typeof value === type;

export class SnapshotIndexError extends Error {}

function isIndexList(value: unknown): value is ProviderIndexDefinition[] {
  return Array.isArray(value) && value.every(index => isRecord(index)
    && typeof index.name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(index.name)
    && Array.isArray(index.columns) && index.columns.length > 0 && index.columns.every(column => typeof column === 'string')
    && (index.noCase === undefined || typeof index.noCase === 'boolean')
    && (index.unique === undefined || typeof index.unique === 'boolean'));
}

export function providerIndexColumns(index: ProviderIndexDefinition): string {
  return index.columns.map(column => quoteIdentifier(column) + (index.noCase === true ? ' COLLATE NOCASE' : '')).join(', ');
}

export function snapshotIndexStatements(record: StoredProviderSnapshot) {
  const beforeRows: string[] = [];
  const afterRows: string[] = [];

  if (record.indexes === undefined) return { beforeRows, afterRows };
  if (!isIndexList(record.indexes)) throw new SnapshotIndexError(`Invalid index declaration for ${record.table}.`);
  const storage = storageName(snapshotSchema(record));
  const names = new Set<string>();

  for (const index of record.indexes) {
    const key = sqliteIdentifierKey(index.name);

    if (names.has(key)) throw new SnapshotIndexError(`Duplicate index ${index.name} on ${record.table}.`);
    names.add(key);

    for (const column of index.columns) {
      if (!record.columns.some(field => field.name === column)) {
        throw new SnapshotIndexError(`Unknown column ${column} for index ${index.name} on ${record.table}.`);
      }
    }

    const name = quoteIdentifier(`_vq_provider_index:${record.table}:${index.name}`);
    const columns = providerIndexColumns(index);

    const statements = index.unique ? beforeRows : afterRows;

    statements.push(`CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX main.${name} ON ${quoteIdentifier(storage)} (${columns})`);
  }

  return { beforeRows, afterRows };
}

function isStoredProviderSnapshot(value: unknown): value is StoredProviderSnapshot {
  return isRecord(value) && ['table', 'providerId', 'definitionId', 'sourcePath', 'fingerprint', 'revision'].every(key => typeof value[key] === 'string')
    && ['asOf', 'expiresAt', 'sourceBytes', 'rowCount'].every(key => typeof value[key] === 'number')
    && optional(value.validatedAt, 'number') && optional(value.etag, 'string') && optional(value.lastModified, 'string')
    && (value.foreignKeys === undefined || isForeignKeyList(value.foreignKeys))
    && (value.indexes === undefined || isIndexList(value.indexes))
    && Array.isArray(value.columns) && value.columns.every(isTabularColumn) && isTabularFormat(value.format);
}

export function parseStoredSnapshot(text: string): StoredProviderSnapshot | undefined {
  const parsed: unknown = JSON.parse(text);

  return isStoredProviderSnapshot(parsed) ? parsed : undefined;
}

export interface ProviderSnapshotRelocation {
  previous: ProviderSnapshotOwner;
  current: ProviderSnapshotOwner;
}

export function validateSnapshotTableName(table: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(table) || /^sqlite_/i.test(table)) {
    throw new Error(`Invalid snapshot table name: ${table}. Use letters, digits, and underscores, starting with a letter.`);
  }
}

export function snapshotSchema(record: StoredProviderSnapshot) {
  return { path: record.table, columns: record.columns, format: record.format };
}

export function providerSnapshotGuards(table: string, storage = table): string[] {
  const timing = storage === table ? 'BEFORE' : 'INSTEAD OF';
  const guards = ['INSERT', 'UPDATE', 'DELETE'].map(operation => `CREATE TRIGGER ${quoteIdentifier(`_vq_provider_${operation.toLowerCase()}:${table}`)} ${timing} ${operation} ON main.${quoteIdentifier(table)}`
      + " BEGIN SELECT RAISE(ABORT, 'Provider tables are read-only'); END");

  return storage === table ? guards : guards.concat(providerSnapshotGuards(storage));
}

export function snapshotTableDefinition(snapshot: StoredProviderSnapshot): ProviderTableDefinition {
  return { name: snapshot.table, description: 'Read-only provider snapshot', primaryKey: ['_vq_row_id'], indexes: snapshot.indexes, foreignKeys: snapshot.foreignKeys,
    columns: [{ name: '_vq_row_id', type: 'INTEGER', nullable: false },
      ...snapshot.columns.map(column => ({ name: column.name, type: providerColumnType(column), nullable: nullableColumn(column, snapshot.format) }))] };
}

export function sameSnapshotOwner(a: ProviderSnapshotOwner, b: ProviderSnapshotOwner): boolean {
  return a.table === b.table && a.providerId === b.providerId && a.definitionId === b.definitionId && a.sourcePath === b.sourcePath;
}

export function updatedSnapshot(existing: StoredProviderSnapshot | undefined, owner: ProviderSnapshotOwner, metadata: ProviderSnapshotMetadata): StoredProviderSnapshot {
  const matches = existing && sameSnapshotOwner(existing, owner) && existing.fingerprint === owner.fingerprint;

  if (!matches || existing.revision !== metadata.revision) {
    throw new Error('An unchanged provider result requires a matching validated snapshot.');
  }

  return { ...existing, asOf: existing.asOf, validatedAt: metadata.validatedAt ?? Date.now(), expiresAt: metadata.expiresAt, etag: metadata.etag, lastModified: metadata.lastModified };
}

export class ProviderSnapshotOperations {
  public constructor(private readonly database: Database, private readonly invalidate: () => void = () => {}) {
    if (ensureRegistry(this.database, PROVIDER_SNAPSHOT_REGISTRY, PROVIDER_SNAPSHOT_REGISTRY_SQL)) this.invalidate();
  }

  private selectRecords(where = '', params: SqlValue[] = []): StoredProviderSnapshot[] {
    return readRows(this.database, `SELECT metadata_json FROM main._vq_provider_snapshots ${where}`, params).flatMap(row => parseStoredSnapshot(String(row[0])) ?? []);
  }

  public list(): StoredProviderSnapshot[] { return this.selectRecords(); }

  public find(table: string): StoredProviderSnapshot | undefined {
    return this.selectRecords('WHERE table_name = ?', [table])[0];
  }

  public assertAvailable(owner: ProviderSnapshotOwner): void {
    validateSnapshotTableName(owner.table);

    if (readRows(this.database, 'SELECT name FROM sqlite_temp_schema WHERE name = ? COLLATE NOCASE', [owner.table]).length) {
      throw new DataFileError(owner.table, 'ownership', 'A temporary relation already uses this provider table name.');
    }

    const existing = this.find(owner.table);

    if (existing && !sameSnapshotOwner(existing, owner)) throw new DataFileError(owner.table, 'ownership', 'This table name belongs to another provider definition.');
    const relations = readRows(this.database, 'SELECT type FROM sqlite_schema WHERE name = ? COLLATE NOCASE', [owner.table]);

    const type = existing && storageName(snapshotSchema(existing)) !== owner.table ? 'view' : 'table';

    if (relations.length && (!existing || relations[0][0] !== type)) throw new DataFileError(owner.table, 'ownership', 'This table name is already owned by another database object.');
  }

  public replace(owner: ProviderSnapshotOwner, snapshot: ProviderTableSnapshot): StoredProviderSnapshot {
    return this.replaceAll([snapshot], () => owner, [])[0];
  }

  public replaceAll(snapshots: ProviderTableSnapshot[], ownerFor: (name: string) => ProviderSnapshotOwner, retained: StoredProviderSnapshot[]): StoredProviderSnapshot[] {
    if (!snapshots.length) return [];
    const records = snapshots.map(snapshot => {
      const owner = ownerFor(snapshot.table);

      if (snapshot.table !== owner.table || snapshot.document.path !== owner.table) throw new Error('Snapshot destination does not match its reserved table.');
      this.assertAvailable(owner);

      return { ...owner, revision: snapshot.revision, asOf: snapshot.asOf, validatedAt: snapshot.validatedAt, expiresAt: snapshot.expiresAt,
        etag: snapshot.etag, lastModified: snapshot.lastModified, columns: [...snapshot.document.columns], indexes: snapshot.indexes, foreignKeys: snapshot.foreignKeys,
        maxSnapshotBytes: snapshot.maxSnapshotBytes, sourceBytes: snapshot.document.sourceBytes, rowCount: snapshot.document.rows.length, format: snapshot.document.format };
    });
    const all = [...records, ...retained];
    const tables = all.map(record => ({ name: record.table, columns: record.columns, indexes: record.indexes,
      foreignKeys: record.foreignKeys, storage: storageName(snapshotSchema(record)) }));
    const indexes = records.map(snapshotIndexStatements);
    const constraints = tables.map(table => providerForeignKeys(table, tables, name => tables.find(item => item.name === name)?.storage ?? name));

    for (const record of retained) {
      for (const key of record.foreignKeys ?? []) {
        const previous = this.find(key.references.table);
        const parent = tables.find(item => item.name === key.references.table);

        if (!previous || storageName(snapshotSchema(previous)) !== parent?.storage) {
          throw new ProviderForeignKeyError(`Refresh ${record.table} when changing the storage of its parent table.`);
        }
      }
    }

    this.transaction(() => {
      for (const record of records) {
        const existing = this.find(record.table);

        if (existing) for (const sql of dropStatements(snapshotSchema(existing))) this.database.run(sql);
      }

      records.forEach((record, i) => {
        this.database.run(tabularTableSql(snapshotSchema(record), tables[i].storage, constraints[i]));
        this.buildIndexes(record, indexes[i].beforeRows);
      });

      records.forEach((record, i) => {
        insertTabularRows(this.database, snapshots[i].document);
        this.buildIndexes(record, indexes[i].afterRows);
        for (const guard of providerSnapshotGuards(record.table, tables[i].storage)) this.database.run(guard);
        this.writeMetadata(record);
      });

      if (!tables.some(table => table.foreignKeys?.length) || readRows(this.database, 'PRAGMA foreign_keys')[0]?.[0] === 1) return;

      for (const table of tables) {
        if (table.foreignKeys?.length && readRows(this.database, "SELECT 1 FROM pragma_foreign_key_check(?, 'main') LIMIT 1", [table.storage]).length) {
          throw new ProviderForeignKeyError(`Foreign key constraint failed for ${table.name}.`);
        }
      }
    });

    return records;
  }

  private buildIndexes(record: StoredProviderSnapshot, statements: string[]): void {
    try {
      for (const sql of statements) this.database.run(sql);
    } catch (error) {
      throw new SnapshotIndexError(`Could not index ${record.table}: ${getErrorMessage(error)}`);
    }
  }

  public touch(owner: ProviderSnapshotOwner, metadata: ProviderSnapshotMetadata): StoredProviderSnapshot {
    const existing = this.find(owner.table);
    const record = updatedSnapshot(existing, owner, metadata);

    this.transaction(() => this.writeMetadata(record));

    return record;
  }

  public relocate(previous: ProviderSnapshotOwner, current: ProviderSnapshotOwner): StoredProviderSnapshot {
    if (!sameSnapshotOwner({ ...previous, sourcePath: current.sourcePath }, current) || previous.fingerprint !== current.fingerprint) {
      throw new DataFileError(previous.table, 'ownership', 'A source move cannot change the provider snapshot identity.');
    }

    const existing = this.find(previous.table);

    if (!existing || !sameSnapshotOwner(existing, previous) || existing.fingerprint !== previous.fingerprint) {
      throw new DataFileError(previous.table, 'ownership', 'The snapshot no longer belongs to the moved definition.');
    }

    const record = { ...existing, sourcePath: current.sourcePath };

    this.transaction(() => this.writeMetadata(record));

    return record;
  }

  private writeMetadata(record: StoredProviderSnapshot): void {
    this.database.run('INSERT OR REPLACE INTO main._vq_provider_snapshots VALUES (?, ?, ?, ?, ?, ?, 1)',
      [record.table, record.providerId, record.definitionId, record.sourcePath, record.fingerprint, JSON.stringify(record)]);
  }

  public remove(owner: ProviderSnapshotOwner): boolean {
    const existing = this.find(owner.table);

    if (!existing) return false;
    if (!sameSnapshotOwner(existing, owner)) throw new DataFileError(owner.table, 'ownership', 'Cannot remove a snapshot owned by another definition.');

    this.transaction(() => {
      for (const sql of dropStatements(snapshotSchema(existing))) this.database.run(sql);
      this.database.run('DELETE FROM main._vq_provider_snapshots WHERE table_name = ?', [existing.table]);
    });

    return true;
  }

  private transaction<T>(work: () => T): T {
    this.invalidate();

    try {
      return withSavepoint(this.database, '_vq_provider_snapshot', work);
    }
    finally {
      this.invalidate();
    }
  }

  public batch<T>(work: () => T): T { return this.transaction(work); }
}
