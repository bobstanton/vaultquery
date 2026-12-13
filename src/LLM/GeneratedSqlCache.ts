import type { App } from 'obsidian';
import type { GeneratedVaultQuery } from './LlmTypes';
import { READ_OUTPUT_KINDS, STATEMENT_KINDS } from './LlmTypes';
import { isOneOf } from '../Database/QueryValues';
import { isRecord } from '../utils/TypeGuards';
import { getDatabaseDir } from '../Settings/Settings';
import { getErrorMessage } from '../utils/ErrorMessages';
import { logger as rootLogger } from '../utils/logger';

const logger = rootLogger.scope('GeneratedSqlCache');
const CACHE_FILE_NAME = 'llm-cache.json';
const MAX_CACHE_ENTRIES = 200;

interface StoredGeneration extends GeneratedVaultQuery {
  key: string;
}

function isTextRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every(option => typeof option === 'string');
}

function isStoredGeneration(value: unknown): value is StoredGeneration {
  return isRecord(value) && typeof value.key === 'string' && typeof value.sql === 'string' && isOneOf(STATEMENT_KINDS, value.statementKind)
    && isOneOf(READ_OUTPUT_KINDS, value.outputKind) && (value.outputOptions === undefined || isTextRecord(value.outputOptions));
}

export class GeneratedSqlCache {
  private loading: Promise<Map<string, GeneratedVaultQuery>> | null = null;

  public constructor(private app: App) {}

  public async get(key: string): Promise<GeneratedVaultQuery | null> {
    return (await this.load()).get(key) ?? null;
  }

  public async set(key: string, generation: GeneratedVaultQuery): Promise<void> {
    const entries = await this.load();

    entries.delete(key);

    entries.set(key, {
      sql: generation.sql,
      statementKind: generation.statementKind,
      outputKind: generation.outputKind,
      outputOptions: generation.outputOptions ? { ...generation.outputOptions } : undefined
    });

    while (entries.size > MAX_CACHE_ENTRIES) {
      const oldest = entries.keys().next();

      if (oldest.done) break;
      entries.delete(oldest.value);
    }

    await this.persist(entries);
  }

  public async invalidate(key: string): Promise<void> {
    const entries = await this.load();

    if (entries.delete(key)) {
      await this.persist(entries);
    }
  }

  private get directory(): string {
    return getDatabaseDir(this.app.vault.configDir);
  }

  private get path(): string {
    return `${this.directory}/${CACHE_FILE_NAME}`;
  }

  private load(): Promise<Map<string, GeneratedVaultQuery>> {
    if (!this.loading) {
      this.loading = this.read();
    }

    return this.loading;
  }

  private async read(): Promise<Map<string, GeneratedVaultQuery>> {
    const entries = new Map<string, GeneratedVaultQuery>();

    try {
      const adapter = this.app.vault.adapter;

      if (!(await adapter.exists(this.path))) {
        return entries;
      }

      const stored: unknown = JSON.parse(await adapter.read(this.path));
      const generations = Array.isArray(stored) ? stored.filter(isStoredGeneration) : [];

      for (const { key, sql, statementKind, outputKind, outputOptions } of generations) {
        entries.set(key, { sql, statementKind, outputKind, outputOptions });
      }
    }
    catch (error: unknown) {
      logger.warn('Failed to read the generated SQL cache', getErrorMessage(error));
    }

    return entries;
  }

  private async persist(entries: Map<string, GeneratedVaultQuery>): Promise<void> {
    try {
      const adapter = this.app.vault.adapter;

      if (!(await adapter.exists(this.directory))) {
        await adapter.mkdir(this.directory);
      }

      const stored: StoredGeneration[] = Array.from(entries, ([key, generation]) => ({ key, ...generation }));

      await adapter.write(this.path, JSON.stringify(stored));
    }
    catch (error: unknown) {
      logger.warn('Failed to save the generated SQL cache', getErrorMessage(error));
    }
  }
}
