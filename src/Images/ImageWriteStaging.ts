import type { Database } from 'sql.js';
import type { QueryRow, SqlParameter } from '../Database/QueryValues';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { withSavepoint } from '../Database/SqlScopes';
import { collectStatementRows } from '../Database/StatementRows';
import type { TableGuard } from '../OtherFiles/SnapshotTable';
import { imageWriteStatements, stripReturningClause, updatedColumns } from '../utils/SQLParsingUtils';
import { stageTags } from './ImageTagWrites';
import type { TagValues } from './ImageTagWrites';
import type { ImageFacts } from './ImageTypes';

export const IMAGE_WRITE_FIELDS = [
  'latitude', 'longitude', 'altitude', 'gps_direction', 'gps_direction_ref',
  'camera_make', 'camera_model', 'lens_model', 'software', 'orientation', 'captured_local', 'captured_offset',
  'iso', 'exposure_time', 'f_number', 'focal_length', 'focal_length_35mm',
  'title', 'creator', 'description', 'copyright', 'rating', 'label', 'keywords', 'city', 'state', 'country', 'sublocation',
] as const satisfies readonly (keyof ImageFacts)[];

export type ImageField = typeof IMAGE_WRITE_FIELDS[number];
export type ImagePatch = Partial<Record<ImageField, string | number | null>>;

export type ImageChange = {
  path: string;
  revision: string;
} & ({ tags?: false; before: ImagePatch; after: ImagePatch } | { tags: true; before: TagValues; after: TagValues });

function value(row: QueryRow, key: string): string | number | null {
  const v = row[key];

  if (v === null || typeof v === 'string' || typeof v === 'number' && Number.isFinite(v)) return v;

  throw new Error(`Invalid image field: ${key}`);
}

export function stageImageWrites(db: Database, sql: string, params: SqlParameter[], guards: readonly TableGuard[]): ImageChange[] {
  const { table, statements } = imageWriteStatements(sql);
  const triggers = db.exec("SELECT sql FROM sqlite_schema WHERE type='trigger' AND tbl_name COLLATE NOCASE IN ('image_files','image_metadata')")[0]?.values ?? [];

  if (triggers.length !== guards.length || triggers.some(([sql]) => !guards.some(guard => guard.sql === sql))
    || db.exec("SELECT 1 FROM sqlite_temp_schema WHERE name COLLATE NOCASE IN ('image_files','image_metadata') OR tbl_name COLLATE NOCASE IN ('image_files','image_metadata') OR name GLOB '_vq_image_stage*'").length) {
    throw new Error('Image writes require the original image table and triggers.');
  }

  return withSavepoint(db, 'vq_image_write', () => {
    db.run('DROP TRIGGER main._vq_image_files_update');
    if (table === 'image_metadata') return stageTags(db, statements, params);
    const supported = new Set<string>(IMAGE_WRITE_FIELDS);

    for (const statement of statements) {
      const fields = updatedColumns(statement, 'image_files');

      if (!fields.size) throw new Error('Specify image metadata fields to update.');
      for (const field of fields) if (!supported.has(field)) throw new Error(`${field} is read-only.`);
    }

    const columns = IMAGE_WRITE_FIELDS.join(',');
    const immutable = db.exec('PRAGMA main.table_info(image_files)')[0].values
      .map(row => String(row[1])).filter(name => !supported.has(name)).map(quoteIdentifier);
    const invalid = IMAGE_WRITE_FIELDS.map(key => `typeof(NEW.${key})='blob' OR (typeof(NEW.${key})='text' AND instr(NEW.${key},char(0))>0)`).join(' OR ');

    db.run(`CREATE TEMP TABLE _vq_image_stage(path TEXT PRIMARY KEY,${columns});
      CREATE TEMP TRIGGER _vq_image_stage_readonly BEFORE UPDATE OF ${immutable.join(',')},rowid,oid,_rowid_ ON main.image_files BEGIN
        SELECT RAISE(ABORT,'Cannot change read-only image fields');
      END;
      CREATE TEMP TRIGGER _vq_image_stage_update BEFORE UPDATE ON main.image_files BEGIN
        SELECT CASE WHEN OLD.source != 'vault' THEN RAISE(ABORT,'External images are read-only') END;
        SELECT CASE WHEN OLD.metadata_status NOT IN ('ready','no_metadata') THEN RAISE(ABORT,'Cannot edit unreadable image metadata') END;
        SELECT CASE WHEN ${invalid} THEN RAISE(ABORT,'Invalid image metadata value') END;
        INSERT OR IGNORE INTO _vq_image_stage VALUES (OLD.path,${IMAGE_WRITE_FIELDS.map(key => 'OLD.' + key).join(',')});
      END;`);

    for (const statement of statements) db.run(stripReturningClause(statement), params);
    const query = db.prepare(`SELECT s.*, f.revision, ${IMAGE_WRITE_FIELDS.map(key => `f.${key} AS new_${key}`).join(',')}
      FROM _vq_image_stage s JOIN main.image_files f USING(path) ORDER BY s.path`);

    try {
      const changes: ImageChange[] = [];

      for (const row of collectStatementRows(query)) {
        const before: ImagePatch = {}, after: ImagePatch = {};

        for (const key of IMAGE_WRITE_FIELDS) {
          if (row[key] === row['new_' + key]) continue;
          before[key] = value(row, key);
          after[key] = value(row, 'new_' + key);
        }

        if (Object.keys(after).length) changes.push({ path: String(row.path), revision: String(row.revision), before, after });
      }

      return changes;
    } finally {
      query.free();
    }
  }, true);
}
