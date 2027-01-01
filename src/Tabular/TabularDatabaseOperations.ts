import { withSavepoint, readRows } from '../Database/SqlScopes';
import { readRows as readSchemaRows } from '../Database/QueryValues';
import type { RowOf } from '../Database/QueryValues';
import { quoteIdentifier, sqliteIdentifierKey } from '../utils/SqlIdentifierUtils';
import type { Database } from 'sql.js';
import { columnNames, DataFileError, isTabularColumn, isTabularFormat } from './TabularTypes';
import { CSV_TABLE_OWNERSHIP_SQL, csvDropOwnedTableSql, ensureRegistry, validateDataFilePath } from './TabularTableOwnership';
import type { RowOrigins, TabularColumn, TabularDocument, TabularFormat, TabularValue } from './TabularTypes';
import { applyArrayUpdates } from './JsonCodec';
import { arraySelect, jsonViewName, publicSelect, storageName } from './JsonViews';
import { loadTabularTable, nullableColumn, tabularTableSql } from './TabularTableLoader';
import type { PreviewResult } from '../Services/PreviewService';
import { splitSqlStatements, extractDmlTargetTable, detectDmlOperation } from '../utils/SQLParsingUtils';

export const DATA_FILE_REGISTRY_SQL = `CREATE TABLE "_vq_data_files" (
  path TEXT PRIMARY KEY NOT NULL,
  relation_name TEXT COLLATE NOCASE UNIQUE,
  columns_json TEXT NOT NULL,
  revision TEXT NOT NULL,
  mtime REAL NOT NULL,
  source_bytes INTEGER NOT NULL,
  format_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('ready', 'unvalidated', 'unavailable')),
  error TEXT,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  CHECK (relation_name IS NULL OR relation_name = path COLLATE BINARY)
)`;

export interface IndexedDataFile {
  readonly path: string;
  readonly relationName: string | null;
  readonly columns: readonly TabularColumn[];
  readonly revision: string;
  readonly mtime: number;
  readonly sourceBytes: number;
  readonly format: TabularFormat | null;
  readonly status: 'ready' | 'unvalidated' | 'unavailable';
  readonly error: string | null;
}

export function dataFileWriteGuardSql(path: string): string[] {
  return ['INSERT', 'UPDATE', 'DELETE'].map(operation => {
    const trigger = quoteIdentifier(`_vq_csv_${operation.toLowerCase()}:${path}`);

    return `CREATE TRIGGER ${trigger} BEFORE ${operation} ON main.${quoteIdentifier(path)} BEGIN SELECT RAISE(ABORT, 'Data file writes require a prepared write plan'); END`;
  });
}

export const DATA_FILE_READY_SQL = `INSERT OR REPLACE INTO main._vq_data_files
  (path, relation_name, columns_json, revision, mtime, source_bytes, format_json, status, error, schema_version)
  VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', NULL, 1)`;

export function dataFileReadyParams(document: TabularDocument, revision: string, mtime: number): (string | number)[] {
  return [document.path, document.path, JSON.stringify(document.columns), revision, mtime, document.sourceBytes, JSON.stringify(document.format)];
}

export const DATA_FILE_UNAVAILABLE_SQL = `INSERT INTO main._vq_data_files
  (path, relation_name, columns_json, revision, mtime, source_bytes, format_json, status, error, schema_version)
  VALUES (?, NULL, ?, ?, ?, ?, ?, 'unavailable', ?, 1)
  ON CONFLICT(path) DO UPDATE SET relation_name = NULL, status = 'unavailable', error = excluded.error`;

const sourceColumns = 'path, relation_name, columns_json, revision, mtime, source_bytes, format_json, status, error';
const sourceSchema = { path: 'text', relation_name: 'nullableText', columns_json: 'text', revision: 'text', mtime: 'number', source_bytes: 'number', format_json: 'nullableText', status: 'text', error: 'nullableText' } as const;

const DATA_FILE_STATUSES: Record<IndexedDataFile['status'], true> = { ready: true, unvalidated: true, unavailable: true };

function isDataFileStatus(value: string): value is IndexedDataFile['status'] {
  return Object.prototype.hasOwnProperty.call(DATA_FILE_STATUSES, value);
}

function indexedSource(row: RowOf<typeof sourceSchema>): IndexedDataFile {
  const columns: unknown = JSON.parse(row.columns_json);
  const format: unknown = row.format_json === null ? null : JSON.parse(row.format_json);

  return {
    path: row.path, relationName: row.relation_name,
    columns: Array.isArray(columns) ? columns.filter(isTabularColumn) : [], revision: row.revision,
    mtime: row.mtime, sourceBytes: row.source_bytes,
    format: isTabularFormat(format) ? format : null,
    status: isDataFileStatus(row.status) ? row.status : 'unavailable', error: row.error,
  };
}

function assertStagedValue(path: string, column: TabularColumn, value: unknown, format: TabularFormat | null): TabularValue {
  if (value === null || value === undefined) {
    if (!format || !nullableColumn(column, format)) throw new DataFileError(path, 'format', `The ${column.name} column cannot hold NULL.`);

    return null;
  }

  if (typeof value === 'string') {
    if (column.type !== 'TEXT' && column.type !== 'JSON') throw new DataFileError(path, 'format', `The ${column.name} column holds numbers.`);

    return value;
  }

  if (typeof value === 'number' && column.type !== 'TEXT' && column.type !== 'JSON') return value;

  throw new DataFileError(path, 'format', `The ${column.name} column cannot hold this value; binary values are not supported.`);
}

export class DataFileDatabaseOperations {
  public constructor(private readonly db: Database, private readonly invalidateStatements: () => void = () => {}) {
    this.invalidateStatements();
    if (!ensureRegistry(this.db, '_vq_data_files', DATA_FILE_REGISTRY_SQL)) this.db.run("UPDATE main._vq_data_files SET status = 'unvalidated' WHERE status = 'ready'");
  }

  public listSources(): IndexedDataFile[] {
    return readSchemaRows(this.db.exec(`SELECT ${sourceColumns} FROM main._vq_data_files ORDER BY path`)[0], sourceSchema).map(indexedSource);
  }

  public getSource(path: string): IndexedDataFile | undefined {
    const row = readSchemaRows(this.db.exec(`SELECT ${sourceColumns} FROM main._vq_data_files WHERE path = ?`, [path])[0], sourceSchema)[0];

    return row && indexedSource(row);
  }

  public replaceSnapshot(document: TabularDocument, revision: string, mtime: number): void {
    const { path } = document;

    validateDataFilePath(path);
    if (/^sqlite_/i.test(path)) throw new DataFileError(path, 'ownership', 'SQLite reserves relation names starting with sqlite_.');
    if (!revision || !Number.isFinite(mtime)) throw new DataFileError(path, 'format', 'A revision and valid modification time are required.');

    this.transaction(() => {
      this.dropOwnedTable(path, true);
      loadTabularTable(this.db, document);

      for (const sql of dataFileWriteGuardSql(storageName(document))) {
        this.db.run(sql);
      }

      this.db.run(DATA_FILE_READY_SQL, dataFileReadyParams(document, revision, mtime));
    });
  }

  public readRecords(path: string): TabularValue[][] {
    validateDataFilePath(path);
    const source = this.getSource(path);

    if (!source || source.status !== 'ready' || source.relationName !== path) {
      throw new DataFileError(path, 'source-changed', 'The snapshot has not been validated against the current file.');
    }

    return readRows(this.db, `SELECT ${columnNames(source.columns).map(quoteIdentifier).join(', ')} FROM main.${quoteIdentifier(source.relationName)} ORDER BY "_vq_row_id"`)
      .map(row => row.map(value => value instanceof Uint8Array ? null : value));
  }

  public stageWrites(path: string, sql: string, preview: (statement: string) => PreviewResult): { preview: PreviewResult; rows: TabularValue[][] } {
    if (readRows(this.db, 'SELECT name FROM sqlite_temp_schema WHERE name = ? COLLATE NOCASE', [path]).length) {
      throw new DataFileError(path, 'ownership', 'A temporary relation shadows this table. Remove it before generating a preview.');
    }

    if (readRows(this.db, "SELECT name FROM sqlite_temp_schema WHERE type = 'trigger' AND tbl_name = ? COLLATE NOCASE", [path]).length) {
      throw new DataFileError(path, 'ownership', 'Writes with user-defined temporary triggers are not supported.');
    }

    const source = this.getSource(path);

    if (!source || source.status !== 'ready' || source.relationName !== path) {
      throw new DataFileError(path, 'source-changed', 'The source is unavailable.');
    }

    const schema = source.format && { path, columns: source.columns, format: source.format };
    const binary = schema && storageName(schema) !== path;
    const expectedGuards = new Set(binary ? [] : dataFileWriteGuardSql(path));
    const triggers = readRows(this.db, "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? COLLATE NOCASE", [path]);

    if (triggers.some(trigger => !expectedGuards.has(String(trigger[1])))) {
      throw new DataFileError(path, 'ownership', 'Writes with user-defined triggers are not supported.');
    }

    const statements = splitSqlStatements(sql);
    const target = extractDmlTargetTable(statements[0] ?? '');
    const view = schema?.format.kind === 'json' && target
      ? schema.format.arrays?.find(item => sqliteIdentifierKey(jsonViewName(path, item)) === sqliteIdentifierKey(target)) : undefined;

    if (view && schema) {
      if (view.wrapper) throw new DataFileError(path, 'format', 'Arrays outside the main records are read-only.');
      if (statements.length !== 1 || detectDmlOperation(sql) !== 'update') throw new DataFileError(path, 'format', 'Array views support one UPDATE statement at a time.');
      const name = jsonViewName(path, view);
      const table = quoteIdentifier(name);
      const fields = view.fields.length ? view.fields : ['value'];
      const select = arraySelect(storageName(schema), view);
      const definition = readRows(this.db, 'SELECT sql FROM sqlite_schema WHERE type = ? AND name = ?', ['view', name])[0];

      if (definition?.[0] !== `CREATE VIEW ${table} AS ${select}` ||
        readRows(this.db, 'SELECT 1 FROM sqlite_temp_schema WHERE tbl_name = ? COLLATE NOCASE UNION ALL SELECT 1 FROM sqlite_schema WHERE type = ? AND tbl_name = ? COLLATE NOCASE', [name, 'trigger', name]).length) {
        throw new DataFileError(path, 'ownership', 'The array view has changed or is shadowed.');
      }

      this.invalidateStatements();

      try {
        return withSavepoint(this.db, '_vq_json_array', () => {
          this.db.run(`DROP VIEW main.${table}`);
          this.db.run(`CREATE TABLE main.${table} (_vq_row_id TEXT PRIMARY KEY, _vq_parent_id, _vq_index INTEGER, ${fields.map(quoteIdentifier).join(', ')})`);
          this.db.run(`INSERT INTO main.${table} ${select}`);
          this.db.run(`CREATE TRIGGER "_vq_array_identity" BEFORE UPDATE OF _vq_row_id, _vq_parent_id, _vq_index, rowid, _rowid_, oid ON ${table}
            BEGIN SELECT RAISE(ABORT, 'Array identities cannot be edited'); END`);
          const result = preview(statements[0]);
          const rows = this.readRecords(path);

          applyArrayUpdates(path, view, schema.columns, rows, result);
          result.dataFileColumns = fields;

          return { preview: result, rows };
        }, true);
      }
      finally {
        this.invalidateStatements();
      }
    }

    for (const statement of statements) {
      const target = extractDmlTargetTable(statement);

      if (!target || sqliteIdentifierKey(target) !== sqliteIdentifierKey(path) || !detectDmlOperation(statement)) {
        throw new DataFileError(path, 'ownership', 'A write batch must target exactly one data file.');
      }
    }

    this.invalidateStatements();
    const results: PreviewResult[] = [];
    const table = quoteIdentifier(path);
    const headers = columnNames(source.columns);

    try {
      return withSavepoint(this.db, '_vq_csv_write_stage', () => {
        if (binary) {
          this.db.run(`DROP VIEW main.${table}`);
          this.db.run(tabularTableSql(schema, path));
          this.db.run(`INSERT INTO main.${table} ${publicSelect(schema)}`);
        }

        for (const trigger of triggers) {
          this.db.run(`DROP TRIGGER ${quoteIdentifier(String(trigger[0]))}`);
        }

        this.db.run(`CREATE TRIGGER "_vq_csv_stage_identity" BEFORE UPDATE OF "_vq_row_id", rowid, _rowid_, oid ON ${table}
        BEGIN SELECT RAISE(ABORT, 'Row identities cannot be edited'); END`);

        for (const statement of statements) {
          this.db.run(`CREATE TRIGGER "_vq_csv_stage_insert_identity" BEFORE INSERT ON ${table} WHEN NEW."_vq_row_id" != -1
          BEGIN SELECT RAISE(ABORT, 'Row identities cannot be inserted explicitly'); END`);

          const result = preview(statement);

          for (const rows of [result.before, result.after]) {
            for (const row of rows) {
              for (const column of source.columns) {
                assertStagedValue(path, column, row[column.name], source.format);
              }
            }
          }

          this.db.run('DROP TRIGGER "_vq_csv_stage_insert_identity"');
          const remove = this.db.prepare(`DELETE FROM ${table} WHERE "_vq_row_id" = ?`);
          const insert = this.db.prepare(`INSERT INTO ${table} (${['_vq_row_id', ...headers].map(quoteIdentifier).join(', ')}) VALUES (${Array(headers.length + 1).fill('?').join(', ')})`);
          const update = this.db.prepare(`UPDATE ${table} SET ${headers.map(header => `${quoteIdentifier(header)} = ?`).join(', ')} WHERE "_vq_row_id" = ?`);

          try {
            if (result.op === 'delete') {
              for (const row of result.before) {
                if (typeof row._vq_row_id === 'number') remove.run([row._vq_row_id]);
              }
            }
            else {
              for (const row of result.after) {
                const id = row._vq_row_id;

                if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw new DataFileError(path, 'format', 'Row identities must be generated by SQLite.');

                const values = source.columns.map(column => assertStagedValue(path, column, row[column.name], source.format));

                if (result.op === 'insert') insert.run([id, ...values]);
                else update.run([...values, id]);
              }
            }
          }
          finally {
            remove.free(); insert.free(); update.free();
          }

          result.table = path;
          result.before.sort((a, b) => Number(a._vq_row_id) - Number(b._vq_row_id));
          result.after.sort((a, b) => Number(a._vq_row_id) - Number(b._vq_row_id));
          results.push(result);
        }

        const rows = this.readRecords(path);

        return {
          preview: results.length === 1 ? results[0] : {
            op: 'multi', table: path, pkCols: ['_vq_row_id'], ids: [], before: [], after: [],
            sqlToApply: results.flatMap(result => result.sqlToApply), multiResults: results,
          },
          rows,
        };
      }, true);
    }
    finally {
      this.invalidateStatements();
    }
  }

  public markUnavailable(path: string, error: string): void {
    validateDataFilePath(path);

    this.transaction(() => {
      this.dropOwnedTable(path);

      this.db.run(DATA_FILE_UNAVAILABLE_SQL, [path, '[]', '', 0, 0, null, error]);
    });
  }

  public remove(path: string): void {
    this.transaction(() => {
      this.dropOwnedTable(path);
      this.db.run('DELETE FROM main._vq_data_files WHERE path = ?', [path]);
    });
  }

  public clear(): void {
    this.transaction(() => {
      for (const source of this.listSources()) {
        this.dropOwnedTable(source.path);
      }

      this.db.run('DELETE FROM main._vq_data_files');
    });
  }

  private dropOwnedTable(path: string, replacing = false): void {
    const sql = csvDropOwnedTableSql(path, readRows(this.db, CSV_TABLE_OWNERSHIP_SQL, [path])[0], replacing);

    for (const statement of sql) this.db.run(statement);
  }

  private transaction(work: () => void): void {
    this.invalidateStatements();

    try {
      withSavepoint(this.db, '_vq_csv_snapshot', work);
    }
    finally {
      this.invalidateStatements();
    }
  }
}

export function stagedRowOrigins(preview: PreviewResult, sourceRows: number, stagedRows: number): RowOrigins {
  const deleted = new Set<number>();

  for (const result of preview.multiResults ?? [preview]) {
    if (result.op !== 'delete') continue;

    for (const row of result.before) {
      deleted.add(Number(row._vq_row_id));
    }
  }

  const origins: (number | null)[] = [];

  for (let index = 0; index < sourceRows; index++) {
    if (!deleted.has(index + 1)) origins.push(index);
  }

  if (origins.length > stagedRows) return [];

  return origins.concat(Array<null>(stagedRows - origins.length).fill(null));
}
