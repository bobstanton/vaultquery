import type { Database } from 'sql.js';
import type { SqlParameter } from '../Database/QueryValues';
import { readRows } from '../Database/SqlScopes';
import { stripReturningClause } from '../utils/SQLParsingUtils';
import type { ImageChange, ImageField } from './ImageWriteStaging';

export const TAG_FIELDS = new Map<string, ImageField>([
  ['exif.Make', 'camera_make'], ['exif.Model', 'camera_model'], ['exif.LensModel', 'lens_model'],
  ['exif.Copyright', 'copyright'], ['exif.Software', 'software'], ['exif.Artist', 'creator'], ['exif.ImageDescription', 'description'],
  ['exif.DateTimeOriginal', 'captured_local'], ['exif.OffsetTimeOriginal', 'captured_offset'],
  ['exif.ISOSpeedRatings', 'iso'], ['gps.Latitude', 'latitude'], ['gps.Longitude', 'longitude'], ['gps.Altitude', 'altitude'],
  ['xmp.title', 'title'], ['xmp.description', 'description'], ['xmp.creator', 'creator'], ['xmp.rights', 'copyright'],
  ['xmp.Rating', 'rating'], ['xmp.Label', 'label'], ['xmp.City', 'city'], ['xmp.State', 'state'],
  ['xmp.Country', 'country'], ['xmp.Location', 'sublocation'],
]);

export type TagValues = Record<string, string | number | null>;

function tagTrigger(op: 'INSERT' | 'UPDATE' | 'DELETE'): string {
  const row = op === 'INSERT' ? 'NEW' : 'OLD';
  const key = `${row}.section || '.' || ${row}.tag`;
  const jsonPath = `'$.' || ${key}`;
  const allowed = [...TAG_FIELDS.keys()].map(name => `'${name}'`).join(',');
  const value = op === 'DELETE' ? 'NULL' : 'NEW.value';
  const original = op === 'INSERT' ? 'NULL' : 'OLD.value';
  const updated = op === 'DELETE' ? `json_remove(metadata,${jsonPath})`
    : `CASE WHEN NEW.value IS NULL THEN json_remove(metadata,${jsonPath})
       ELSE json_set(coalesce(metadata,'{}'),${jsonPath},NEW.value) END`;

  return `CREATE TEMP TRIGGER _vq_image_stage_${op} INSTEAD OF ${op} ON main.image_metadata BEGIN
    SELECT CASE WHEN ${row}.section IS NULL OR ${row}.tag IS NULL OR ${key} NOT IN (${allowed})
      THEN RAISE(ABORT,'Unsupported or read-only image tag') END;
    SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM image_files WHERE path=${row}.path AND source='vault'
      AND metadata_status IN ('ready','no_metadata')) THEN RAISE(ABORT,'Expected a readable vault image') END;
    ${op === 'INSERT' ? `SELECT CASE WHEN NEW.value IS NULL OR NEW.value_num IS NOT NULL
      THEN RAISE(ABORT,'Insert a tag using path, section, tag and value') END;
      SELECT CASE WHEN EXISTS(SELECT 1 FROM image_files WHERE path=NEW.path AND json_type(metadata,${jsonPath}) IS NOT NULL)
        THEN RAISE(ABORT,'Image tag already exists') END;` : ''}
    SELECT CASE WHEN typeof(${value})='blob' OR instr(${value},char(0))>0 THEN RAISE(ABORT,'Invalid tag value') END;
    INSERT INTO _vq_image_stage(path,field,original,proposed) VALUES(${row}.path,${key},${original},${value})
      ON CONFLICT(path,field) DO UPDATE SET proposed=excluded.proposed;
    UPDATE image_files SET metadata=${updated} WHERE path=${row}.path;
  END;`;
}

export function stageTags(db: Database, statements: string[], params: SqlParameter[]): ImageChange[] {
  db.run(`CREATE TEMP TABLE _vq_image_stage(path TEXT,field TEXT,original,proposed,PRIMARY KEY(path,field));
    CREATE TEMP TRIGGER _vq_image_stage_keys INSTEAD OF UPDATE OF path,section,tag,value_num ON main.image_metadata
      BEGIN SELECT RAISE(ABORT,'Only image_metadata.value is writable'); END;
    ${tagTrigger('INSERT')} ${tagTrigger('UPDATE')} ${tagTrigger('DELETE')}`);

  for (const sql of statements) db.run(stripReturningClause(sql), params);
  const changes = new Map<string, ImageChange & { tags: true }>();

  for (const [path, revision, key, old, value] of readRows(db, `SELECT path,revision,field,original,proposed
      FROM _vq_image_stage JOIN main.image_files USING(path) WHERE original IS NOT proposed ORDER BY path,field`)) {
    if (typeof path !== 'string' || typeof revision !== 'string' || typeof key !== 'string'
      || old instanceof Uint8Array || value instanceof Uint8Array) throw new Error('Invalid image tag.');
    const change = changes.get(path) ?? { path, revision, tags: true, before: {}, after: {} };

    change.before[key] = old;
    change.after[key] = value;
    changes.set(path, change);
  }

  return [...changes.values()];
}
