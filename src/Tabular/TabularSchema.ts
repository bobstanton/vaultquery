import type { SchemaTable } from '../Database/SchemaDocumentation';
import type { IndexedDataFile } from './TabularDatabaseOperations';
import { jsonViewName } from './JsonViews';
import { isAbsoluteRootPath } from '../External/ExternalRootSettings';
import { dataFileLabel } from './TabularTypes';
import type { TabularColumn, TabularFormat } from './TabularTypes';

function arraySchemaTables(path: string, format: TabularFormat | null, writable: boolean): SchemaTable[] {
  if (format?.kind !== 'json') return [];

  return (format.arrays ?? []).map(view => ({
    name: jsonViewName(path, view), isView: true, section: 'JSON arrays',
    notes: [writable && !view.wrapper ? 'Supports one UPDATE per preview.' : 'Read-only array.'],
    columns: [
      { name: '_vq_row_id', type: 'TEXT', description: 'Item identity within this snapshot.' },
      { name: '_vq_parent_id', type: view.steps.length === 1 ? 'INTEGER' : 'TEXT', description: 'Parent row identity.' },
      { name: '_vq_index', type: 'INTEGER', description: 'Zero-based array position.' },
      ...(view.fields.length ? view.fields : ['value']).map(name => ({ name, type: 'ANY', description: 'JSON value.' })),
    ],
  }));
}

export function snapshotSchemaTables(snapshots: readonly { table: string; columns: readonly TabularColumn[]; format: TabularFormat }[]): SchemaTable[] {
  return snapshots.flatMap(snapshot => [{ name: snapshot.table, isView: false,
    columns: dataFileColumns(snapshot.columns, 'snapshot is replaced'), notes: [
      'Read-only provider snapshot. Reference the table name in FROM or JOIN. Cached reads may start a background refresh.',
      'Snapshot-only results display original fields, including underscore-prefixed names, and hide internal row identities. Mixed results keep existing renderer defaults.',
    ] }, ...arraySchemaTables(snapshot.table, snapshot.format, false)]);
}

export function dataFileSchemaTables(sources: readonly IndexedDataFile[]): SchemaTable[] {
  return sources.filter(source => source.status === 'ready').flatMap(source => [{ name: source.path, isView: false,
    columns: dataFileColumns(source.columns, 'file is reindexed'), notes: [
      `Quote the complete vault-relative ${dataFileLabel(source.path)} path as one SQLite identifier in FROM/JOIN and INSERT/UPDATE/DELETE. Writes use preview/apply and may target one file per batch. INSERT requires a field list or DEFAULT VALUES.`,
      `${dataFileLabel(source.path)}-only table results display original fields, including underscore-prefixed names, and hide internal row identities. Mixed results keep existing renderer defaults; use a visible SQL alias for hidden fields.`,
    ] }, ...arraySchemaTables(source.path, source.format, !isAbsoluteRootPath(source.path))]);
}

const COLUMN_NOTES: Record<TabularColumn['type'], string> = {
  TEXT: 'Original field; values remain text.',
  INTEGER: 'Whole number from the source file.',
  REAL: 'Number from the source file.',
  BOOLEAN: 'Stored as 1 or 0; written back as true or false.',
  JSON: 'JSON text. Use json_extract to read nested values.',
};

function dataFileColumns(columns: readonly TabularColumn[], replacement: string) {
  return [{ name: '_vq_row_id', type: 'INTEGER', description: `Internal row identity; changes when the ${replacement}.` },
    ...columns.map(column => ({ name: column.name, type: column.type === 'BOOLEAN' ? 'INTEGER' : column.type === 'JSON' ? 'TEXT' : column.type,
      description: COLUMN_NOTES[column.type] }))];
}
