import type { Database } from 'sql.js';
import type { IndexNoteData } from '../types';
import type { IndexingDbAdapter } from './IndexingOperations';
import { INDEXING_SQL, MAX_ROWS_PER_INSERT_BATCH, noteToParams, propertyToParams } from './IndexingQueries';
import { BLOCKS_ENTITY, EMBEDS_ENTITY, HEADINGS_ENTITY, LINKS_ENTITY, LIST_ITEMS_ENTITY, TABLE_CELLS_ENTITY, TABLES_SQL, TAGS_ENTITY, TASKS_ENTITY, UNRESOLVED_LINKS_ENTITY, entityInsertRow, tableInsertRow } from './EntityDescriptors';
import type { InsertEntityDescriptor, SqlParam } from './EntityDescriptors';

const CHILD_TABLES = [
  'properties', 'tables', TABLE_CELLS_ENTITY.table, TASKS_ENTITY.table, HEADINGS_ENTITY.table,
  LINKS_ENTITY.table, UNRESOLVED_LINKS_ENTITY.table, EMBEDS_ENTITY.table, TAGS_ENTITY.table,
  LIST_ITEMS_ENTITY.table, BLOCKS_ENTITY.table
];

const CUSTOM_TRIGGER = `
  SELECT 1 FROM (
    SELECT name, tbl_name FROM sqlite_schema WHERE type = 'trigger'
    UNION ALL SELECT name, tbl_name FROM sqlite_temp_schema WHERE type = 'trigger'
  ) WHERE lower(tbl_name) IN ('notes', '${CHILD_TABLES.join("', '")}')
    AND name NOT IN ('trg_notes_auto_derive', 'trg_properties_auto_type', 'trg_links_auto_derive',
                     'trg_table_cells_auto_type', 'trg_table_cells_sync', 'trg_props_mat_note_delete')
  LIMIT 1`;

export function tryClearIndex(db: Database): boolean {
  if (db.exec(CUSTOM_TRIGGER).length) return false;
  const dependents = db.exec(`
    SELECT 1 FROM sqlite_schema s, pragma_foreign_key_list(s.name) fk
    WHERE s.type = 'table' AND s.name NOT IN ('${CHILD_TABLES.join("', '")}')
      AND lower(fk."table") IN ('notes', '${CHILD_TABLES.join("', '")}')
    LIMIT 1`);

  if (dependents.length) return false;
  const enabled = db.exec('PRAGMA foreign_keys')[0].values[0][0];

  if (enabled) db.run('PRAGMA foreign_keys = OFF');

  try {
    db.run('BEGIN');

    try {
      for (const table of CHILD_TABLES) db.run(`DELETE FROM main.${table}`);
      db.run('DELETE FROM main.notes');
      db.run('COMMIT');

      return true;
    } catch (error) {
      db.run('ROLLBACK');

      throw error;
    }
  } finally {
    if (enabled) db.run('PRAGMA foreign_keys = ON');
  }
}

function insertRows<T>(adapter: IndexingDbAdapter, batch: IndexNoteData[], sql: string, columns: number, items: (data: IndexNoteData) => T[] | undefined, row: (path: string, item: T) => SqlParam[]): void {
  let rows: SqlParam[][] = [];

  for (const data of batch) {
    const values = items(data);

    if (!values) continue;

    for (const item of values) {
      rows.push(row(data.note.path, item));

      if (rows.length === MAX_ROWS_PER_INSERT_BATCH) {
        adapter.runMultiRowInsert(sql, columns, rows);
        rows = [];
      }
    }
  }

  if (rows.length) adapter.runMultiRowInsert(sql, columns, rows);
}

function hasDuplicateArrayKey(data: IndexNoteData): boolean {
  let seen: Set<string> | undefined;

  for (const { key, arrayIndex } of data.frontmatterData ?? []) {
    if (arrayIndex === null) continue;
    seen ??= new Set<string>();
    const id = arrayIndex + ':' + key;

    if (seen.has(id)) return true;
    seen.add(id);
  }

  return false;
}

export function tryInsertRebuildBatch(adapter: IndexingDbAdapter, batch: IndexNoteData[]): boolean {
  if (batch.some(data => data.userViews?.length || data.userFunctions?.length || data.userTriggers?.length || hasDuplicateArrayKey(data))
      || adapter.exec(CUSTOM_TRIGGER, []).length) return false;

  const paths = batch.map(data => data.note.path);

  if (new Set(paths).size !== paths.length ||
      adapter.exec(`SELECT 1 FROM notes WHERE path IN (${paths.map(() => '?').join(',')}) LIMIT 1`, paths).length) return false;

  for (const { note } of batch) adapter.runPrepared(INDEXING_SQL.INSERT_NOTE, noteToParams(note));

  insertRows(adapter, batch, INDEXING_SQL.INSERT_PROPERTY_BASE, 5,
    data => data.frontmatterData, propertyToParams);
  insertRows(adapter, batch, TABLES_SQL.INSERT_BASE, TABLES_SQL.INSERT_COLUMNS,
    data => data.tables, tableInsertRow);

  function insert<T, R extends Record<string, SqlParam>>(entity: InsertEntityDescriptor<T, R>, items: (data: IndexNoteData) => T[] | undefined): void {
    insertRows(adapter, batch, entity.insertBaseSql, entity.insertColumnCount, items,
      (path, item) => entityInsertRow(entity, path, entity.normalize(item)));
  }

  insert(TABLE_CELLS_ENTITY, data => data.tableCells);
  insert(TASKS_ENTITY, data => data.tasks);
  insert(HEADINGS_ENTITY, data => data.headings);
  insert(LINKS_ENTITY, data => data.links);
  insert(UNRESOLVED_LINKS_ENTITY, data => data.unresolvedLinks);
  insert(EMBEDS_ENTITY, data => data.embeds);
  insert(TAGS_ENTITY, data => data.tags);
  insert(LIST_ITEMS_ENTITY, data => data.listItems);
  insert(BLOCKS_ENTITY, data => data.blocks);

  return true;
}
