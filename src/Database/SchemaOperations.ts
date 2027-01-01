import { ensureOtherFileSchema } from '../OtherFiles/OtherFileDatabaseOperations';
import { ensureImageSchema } from '../Images/ImageDatabaseOperations';
import { ensureExternalFolderSchema } from '../External/ExternalFolderSchema';
import type { Database } from 'sql.js';
import { getTablesOnlySQL, getIndexesForFeatures, generatePropertiesMatRefreshSql, PROPERTIES_MAT_TABLE, PROPERTIES_TABLE_SQL } from './DatabaseSchema';
import { withSavepoint } from './SqlScopes';
import type { EnabledFeatures } from './DatabaseSchema';
import { dropUserTriggers } from './TriggerActivation';
import { PRAGMA_STATEMENTS } from './SchemaQueries';

export const DEFAULT_ENABLED_FEATURES: EnabledFeatures = {
  indexContent: true,
  indexFrontmatter: true,
  indexTables: true,
  indexTasks: true,
  indexHeadings: true,
  indexLinks: true,
  indexUnresolvedLinks: true,
  indexEmbeds: true,
  indexTags: true,
  indexListItems: true,
  indexBlocks: true
};

export function execSchemaBundle(db: Database, sql: string): void {
  db.run('BEGIN');

  try {
    db.run('PRAGMA foreign_keys = ON;');
    db.exec(sql);
    db.run('COMMIT');
  } catch (e) {
    db.run('ROLLBACK');

    throw e;
  }
}

export function initializeDatabase(db: Database, registerFunctions: () => void, keepLiveTriggers = false): void {
  if (!keepLiveTriggers) dropUserTriggers(db);
  runPragmaStatements(db);
  registerFunctions();
  createSchema(db);
}

export function createSchema(db: Database): void {
  migratePropertiesValueTypeDefault(db);
  execSchemaBundle(db, getTablesOnlySQL());

  ensureOtherFileSchema(db);
  ensureImageSchema(db);
  ensureExternalFolderSchema(db);
}

function migratePropertiesValueTypeDefault(db: Database): void {
  const valueType = db.exec('PRAGMA main.table_info(properties)')[0]?.values.find(column => column[1] === 'value_type');

  if (!valueType || valueType[4] !== null) return;

  withSavepoint(db, 'vq_properties_value_type_default', () => {
    db.run('CREATE TEMP TABLE _vq_properties_migration AS SELECT path, key, value, value_type, array_index FROM main.properties');
    db.run('DROP TABLE main.properties');
    db.run(PROPERTIES_TABLE_SQL);
    db.run('INSERT INTO main.properties (path, key, value, value_type, array_index) SELECT path, key, value, value_type, array_index FROM temp._vq_properties_migration');
    db.run('DROP TABLE temp._vq_properties_migration');
  });
}

export interface IndexCreationState {
  indexesCreated: boolean;
  enabledFeatures: EnabledFeatures | null;
}

export function createIndexes(db: Database, features: EnabledFeatures | undefined, state: IndexCreationState, logError: (message: string, error: unknown) => void): void {
  if (features) {
    state.enabledFeatures = features;
  }

  if (state.indexesCreated) return;

  try {
    execSchemaBundle(db, getIndexesForFeatures(state.enabledFeatures ?? DEFAULT_ENABLED_FEATURES));
    state.indexesCreated = true;
  } catch (error) {
    logError('Error creating indexes', error);
  }
}

export function runPragmaStatements(db: Database): void {
  for (const pragma of PRAGMA_STATEMENTS) {
    db.run(pragma);
  }
}

export class MatRefreshSqlCache {
  private cache: { statements: string[] } | null | undefined = undefined;

  public invalidate(): void {
    this.cache = undefined;
  }

  public get(db: Database, getAllPropertyKeys: () => string[]): { statements: string[] } | null {
    if (this.cache === undefined) {
      const pragma = db.exec(`PRAGMA table_info(${PROPERTIES_MAT_TABLE})`);
      const columns = (pragma[0]?.values ?? []).map(row => String(row[1]));

      this.cache = columns.length === 0 ? null : generatePropertiesMatRefreshSql(getAllPropertyKeys(), columns);
    }

    return this.cache;
  }
}
