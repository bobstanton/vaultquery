import { insertRowsChunked, sqlInsertBatchSize } from '../Database/SqlHelpers';
import { hasWrapper, storageName } from '../Tabular/JsonViews';
import { dropStatements, tabularTableSql, viewStatements } from '../Tabular/TabularTableLoader';
import { columnNames } from '../Tabular/TabularTypes';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { ensureRegistry } from '../Tabular/TabularTableOwnership';
import { parseStoredSnapshot, PROVIDER_SNAPSHOT_REGISTRY, PROVIDER_SNAPSHOT_REGISTRY_SQL, providerSnapshotGuards, snapshotIndexStatements, snapshotSchema } from './ProviderSnapshotOperations';
import { toSqlParameter } from '../utils/TypeGuards';
import type { ProviderSnapshotRelocation, StoredProviderSnapshot } from './ProviderSnapshotOperations';
import type { ProviderTableSnapshot } from './TableProviderTypes';

interface SnapshotReader {
  all(sql: string, params?: (string | number | null)[]): Promise<Record<string, unknown>[]>;
}

interface SnapshotMirror extends SnapshotReader {
  run(sql: string, params?: (string | number | null)[]): Promise<number>;
  withTx<T>(work: () => T | Promise<T>): Promise<T>;
}

function sameMirroredSnapshot(previous: StoredProviderSnapshot, current: StoredProviderSnapshot): boolean {
  return previous.revision === current.revision && previous.rowCount === current.rowCount
    && JSON.stringify(previous.foreignKeys) === JSON.stringify(current.foreignKeys)
    && JSON.stringify(previous.indexes) === JSON.stringify(current.indexes)
    && JSON.stringify(previous.columns) === JSON.stringify(current.columns);
}

export async function publishProviderSnapshots(
  main: SnapshotReader, mirror: SnapshotMirror, tables: readonly string[],
  relocations: readonly ProviderSnapshotRelocation[] = [], snapshots: readonly ProviderTableSnapshot[] = [],
): Promise<void> {
  await mirror.withTx(async () => {
    await ensureRegistry(mirror, PROVIDER_SNAPSHOT_REGISTRY, PROVIDER_SNAPSHOT_REGISTRY_SQL);
    const copies = new Set(tables);

    for (const relocation of relocations) {
      const table = relocation.current.table;
      const current = parseStoredSnapshot(String((await main.all('SELECT metadata_json FROM main._vq_provider_snapshots WHERE table_name = ?', [table]))[0].metadata_json));
      const previousRow = (await mirror.all('SELECT metadata_json FROM main._vq_provider_snapshots WHERE table_name = ?', [table]))[0];
      const previous = previousRow ? parseStoredSnapshot(String(previousRow.metadata_json)) : undefined;

      if (!current || !previous || !sameMirroredSnapshot(previous, current)) { copies.add(table); continue; }

      await mirror.run('UPDATE main._vq_provider_snapshots SET source_path = ?, metadata_json = ? WHERE table_name = ?',
        [current.sourcePath, JSON.stringify(current), table]);
    }

    const loads: { record: StoredProviderSnapshot; indexes: ReturnType<typeof snapshotIndexStatements> }[] = [];

    for (const table of copies) {
      const recordRow = (await main.all('SELECT metadata_json FROM main._vq_provider_snapshots WHERE table_name = ?', [table]))[0];
      const record = recordRow ? parseStoredSnapshot(String(recordRow.metadata_json)) : undefined;
      const previousRow = (await mirror.all('SELECT metadata_json FROM main._vq_provider_snapshots WHERE table_name = ?', [table]))[0];
      const previous = previousRow && parseStoredSnapshot(String(previousRow.metadata_json));
      const type = previous && storageName(snapshotSchema(previous)) !== table ? 'view' : 'table';
      const relation = (await mirror.all('SELECT type FROM sqlite_schema WHERE name = ? COLLATE NOCASE', [table]))[0];

      if (relation && (!previous || relation.type !== type)) throw new Error(`Provider mirror table name is occupied: ${table}.`);
      if (previous) for (const sql of dropStatements(snapshotSchema(previous))) await mirror.run(sql);
      await mirror.run('DELETE FROM main._vq_provider_snapshots WHERE table_name = ?', [table]);
      if (record) loads.push({ record, indexes: snapshotIndexStatements(record) });
    }

    for (const { record, indexes } of loads) {
      const schema = snapshotSchema(record);
      const storage = storageName(schema);
      const sql = record.foreignKeys?.length
        ? (await main.all("SELECT sql FROM main.sqlite_schema WHERE type = 'table' AND name = ?", [storage]))[0]?.sql
        : tabularTableSql(schema);

      if (typeof sql !== 'string') throw new Error('Missing provider schema for ' + storage);
      await mirror.run(sql);

      for (const index of indexes.beforeRows) await mirror.run(index);
    }

    for (const { record, indexes } of loads) {
      const table = record.table;
      const schema = snapshotSchema(record);
      const storage = storageName(schema);

      const fresh = storage === table && !hasWrapper(schema) && snapshots.find(snapshot =>
        snapshot.table === table && snapshot.revision === record.revision && snapshot.document.rows.length === record.rowCount);
      const columns = columnNames(record.columns);

      if (!fresh) {
        columns.unshift('_vq_row_id');
        if (hasWrapper(schema)) columns.push('_vq_wrapper');
      }

      const quotedColumns = columns.map(quoteIdentifier).join(', ');
      const insert = (placeholders: string) => `INSERT INTO main.${quoteIdentifier(storage)} (${quotedColumns}) VALUES ${placeholders}`;

      if (fresh) {
        await insertRowsChunked(mirror, insert, fresh.document.rows, columns.length);
      } else {
        const batchSize = sqlInsertBatchSize(columns.length);
        let lastId = 0;

        while (true) {
          const rows = await main.all(`SELECT ${quotedColumns} FROM main.${quoteIdentifier(storage)} WHERE "_vq_row_id" > ? ORDER BY "_vq_row_id" LIMIT ?`, [lastId, batchSize]);

          if (!rows.length) break;

          const values = rows.map(row => columns.map(column => toSqlParameter(row[column])));

          await insertRowsChunked(mirror, insert, values, columns.length);
          lastId = Number(rows[rows.length - 1]._vq_row_id);
        }
      }

      for (const sql of indexes.afterRows) await mirror.run(sql);
      for (const sql of viewStatements(schema)) await mirror.run(sql);

      for (const guard of providerSnapshotGuards(table, storage)) {
        await mirror.run(guard);
      }

      await mirror.run('INSERT INTO main._vq_provider_snapshots VALUES (?, ?, ?, ?, ?, ?, 1)',
        [table, record.providerId, record.definitionId, record.sourcePath, record.fingerprint, JSON.stringify(record)]);
    }
  });
}
