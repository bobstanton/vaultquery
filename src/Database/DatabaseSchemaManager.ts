import type { Database } from 'sql.js';
import { textValue } from './QueryValues';
import { generateDynamicPropertiesView, generateNotePropertiesView, generateDynamicTableViews, MAX_PROPERTY_COLUMNS } from './DatabaseSchema';
import { selectPropertyViewKeys } from '../utils/PropertyViewUtils';
import { SQL_QUERIES, getViewColumnsPragma, processTableStructureResults } from './SchemaQueries';
import { hashString } from '../utils/StringUtils';
import type { TableStructure } from './DatabaseSchema';
import { logger as rootLogger } from '../utils/logger';

const logger = rootLogger.scope('DatabaseSchema');

export class DatabaseSchemaManager {
  private lastTableStructuresHash: string | null = null;

  public onPropertiesViewRebuilt: (() => void) | null = null;

  public constructor(private db: Database, private beforeSchemaChange: () => void = () => {}) {}

  private queryStrings(sql: string, { columnIndex = 0, allowMissingTable = false } = {}): string[] {
    try {
      const result = this.db.exec(sql);

      if (result.length === 0 || result[0].values.length === 0) {
        return [];
      }

      return result[0].values.map(row => textValue(row[columnIndex]));
    } catch (error) {
      if (allowMissingTable && error instanceof Error && /^no such table:/i.test(error.message)) return [];

      logger.error('Database schema query failed', { sql, columnIndex }, error);

      throw error;
    }
  }

  getAllPropertyKeys(): string[] {
    return this.queryStrings(SQL_QUERIES.GET_ALL_PROPERTY_KEYS);
  }

  getViewNames(): string[] {
    return this.queryStrings(SQL_QUERIES.GET_VIEW_NAMES);
  }

  getViewColumns(viewName: string): string[] {
    return this.queryStrings(getViewColumnsPragma(viewName), { columnIndex: 1, allowMissingTable: true });
  }

  rebuildPropertiesView(): void {
    const { keys, omittedColumns } = selectPropertyViewKeys(this.getPropertyKeyUsage(), MAX_PROPERTY_COLUMNS);

    if (omittedColumns > 0) {
      logger.warn(`Property views include the ${MAX_PROPERTY_COLUMNS} most-used property columns; ${omittedColumns} more are available through the properties table`);
    }

    this.beforeSchemaChange();
    this.db.exec('SAVEPOINT vq_rebuild_properties_view');

    try {
      this.db.exec(generateDynamicPropertiesView(keys));
      this.db.exec(generateNotePropertiesView(keys));
      this.db.exec('RELEASE vq_rebuild_properties_view');
    }

    catch (error) {
      this.db.exec('ROLLBACK TO vq_rebuild_properties_view; RELEASE vq_rebuild_properties_view');
      logger.error('Error rebuilding properties view', error);

      throw error;
    }

    this.onPropertiesViewRebuilt?.();
  }

  private getPropertyKeyUsage(): Array<{ key: string; notes: number }> {
    const result = this.db.exec(SQL_QUERIES.GET_PROPERTY_KEY_USAGE);

    return (result[0]?.values ?? []).map(row => ({ key: textValue(row[0]), notes: Number(row[1]) }));
  }

  discoverTableStructures(): TableStructure[] {
    return processTableStructureResults(this.db.exec(SQL_QUERIES.DISCOVER_TABLE_STRUCTURES)[0]);
  }

  rebuildTableViews(enableDynamicTableViews: boolean): boolean {
    if (!enableDynamicTableViews) {
      return false;
    }

    try {
      const structures = this.discoverTableStructures();

      if (structures.length === 0) {
        return false;
      }

      // Skip the DROP/CREATE churn when nothing changed. This runs after every
      // realtime indexing drain, and most saves don't alter table structures.
      const structuresHash = hashString(JSON.stringify(structures));

      if (structuresHash === this.lastTableStructuresHash) {
        return false;
      }

      const viewSQL = generateDynamicTableViews(structures);

      if (viewSQL) {
        this.beforeSchemaChange();
        this.db.exec(viewSQL);
      }

      this.lastTableStructuresHash = structuresHash;

      return Boolean(viewSQL);
    }

    catch (error) {
      logger.error('Error rebuilding table views', error);

      return false;
    }
  }
}
