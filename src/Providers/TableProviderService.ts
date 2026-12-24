import { providerForeignKeys, ProviderForeignKeyError } from './ProviderForeignKeys';
import { resolveProviderNames } from './ProviderIdentifiers';
import { type AttachedDatabases, databaseCompletions, SQLITE_LANGUAGE } from '../Database/AttachedDatabases';
import { providerIndexColumns } from './ProviderSnapshotOperations';
import { providerStorageKey, splitStorage, storageCompletions } from './ProviderStorage';
import { SerialQueue } from '../utils/SerialQueue';
import type { ProviderStorageKey, StoredProviderDatabase, ProviderImage, SharedRefresh } from './ProviderStorage';
import { hasPlaceholders } from 'placeholder-resolver/core';
import type { SchemaTable } from '../Database/SchemaDocumentation';
import { sqliteIdentifierKey } from '../utils/SqlIdentifierUtils';
import { MarkdownRenderChild, type MarkdownPostProcessorContext } from 'obsidian';
import { databaseSize, renderProviderDefinition, renderProviderError, renderProviderBlockMessage } from '../Renderers/ProviderDefinitionRenderer';
import { scanMarkdownCodeFences } from '../utils/MarkdownFenceUtils';
import { hashString } from '../utils/StringUtils';
import { logger as rootLogger } from '../utils/logger';
import { getErrorMessage } from '../utils/ErrorMessages';
import { quoteValidatedIdentifier, validateSqlIdentifier } from '../utils/SqlIdentifierUtils';
import { formatUnknownValue } from '../utils/ResultFormatUtils';
import { insertRowsChunked, relationExists } from '../Database/SqlHelpers';
import type { VaultDatabase } from '../Database/DatabaseService';
import type { WorkerDatabase } from '../Database/WorkerDatabaseService';
import type { ProviderSnapshotCoordinator } from './ProviderSnapshotCoordinator';
import { snapshotSchemaTables } from '../Tabular/TabularSchema';
import { referencesRoot } from '../Parameters/ParameterOptions';
import { hasNotePlaceholders, noteTextResolver } from '../Services/NoteText';
import type { ContextProvider } from 'placeholder-resolver/core';
import type { IndexedProviderDefinitionBlock, ProviderColumnDefinition, ProviderDefinitionBlockContext, ProviderDefinitionCompletionConfig, ProviderIndexDefinition, ProviderLoadMode, ProviderRefreshDefinition, ProviderRefreshResult, ProviderRowValue, ProviderTableDefinition, ProviderTablesChangedEvent, TableProviderRegistration, TableProviderStatus, VaultQueryTableProvider } from './TableProviderTypes';

const logger = rootLogger.scope('ProviderTables');
const RECENT_REFRESH_SKIP_MS = 5000;
const REFRESH_BACKOFF_BASE_MS = 30_000;
const REFRESH_BACKOFF_MAX_MS = 15 * 60_000;
const PROVIDER_REFRESH_CONCURRENCY = 3;
const EMPTY_STATUS_CELL = '-';

type SharedWriter = Pick<VaultDatabase, 'run'>;
type ProviderDatabase = VaultDatabase | WorkerDatabase;
type SqlParam = string | number | null;

interface RuntimeRefreshDefinition {
  providerId: string;
  providerDisplayName: string;
  language: string;
  sourcePath: string;
  blockIndex: number;
  blockHash: string;
  definition: ProviderRefreshDefinition;
  error?: string;
  parseError?: boolean;
  parameters?: ProviderParameters;
  storageKey?: ProviderStorageKey;
}

type RuntimeTableStatus = TableProviderStatus & { definitionBlockHash?: string };

interface RenderedProviderBlock {
  language: string;
  source: string;
  sourcePath: string;
  owner: MarkdownRenderChild;
  badges?: Map<HTMLElement, TableProviderStatus | undefined>;
  providerId?: string;
  definitionId?: string;
}

interface ProviderParameters {
  source: string;
  values?: Record<string, unknown>;
}

interface ParsedProviderDefinition {
  parameters?: ProviderParameters;
  storageKey?: ProviderStorageKey;
  definition: ProviderRefreshDefinition;
  context: ProviderDefinitionBlockContext;
}

function assertLoadMode(value: unknown): asserts value is ProviderLoadMode | undefined {
  if (value !== undefined && value !== 'eager' && value !== 'lazy') throw new Error('Provider loadMode must be eager or lazy.');
}

function providerStatusLabel(status: TableProviderStatus | undefined, lazy: boolean, loading: boolean): string {
  const state = status?.snapshotState;
  const label = state ? state.charAt(0).toUpperCase() + state.slice(1) : 'OK';

  if (loading) return status?.lastRefreshAt != null ? 'Refreshing' : 'Loading';
  if (status?.lastError) return `${state === 'stale' ? label : 'Last error'}: ${status.lastError}`;
  if (!status || state === 'pending') return lazy ? 'Deferred' : 'Pending';

  return label;
}

function refreshErrorDetails(runtime: { providerId: string; definition: ProviderRefreshDefinition }, error: unknown) {
  return { provider: runtime.providerId, definition: runtime.definition.id, error: getErrorMessage(error) };
}

export class TableProviderService {
  private readonly shared = new Map<string, StoredProviderDatabase>();
  private readonly sharedQueue = new SerialQueue();
  private providers = new Map<string, VaultQueryTableProvider>();
  private builtInProviders = new Set<string>();
  private readonly pendingTables = new Map<Promise<void>, Set<string>>();
  private registeredTableKeys?: ReadonlySet<string>;
  private providersByLanguage = new Map<string, VaultQueryTableProvider>();
  private indexedBlocksByPath = new Map<string, IndexedProviderDefinitionBlock[]>();
  private definitions = new Map<string, RuntimeRefreshDefinition>();
  private duplicateDefinitionKeys = new Set<string>();
  private tableStatus = new Map<string, RuntimeTableStatus>();
  private recentRefreshes = new Map<string, { refreshedAt: number; blockHash: string }>();
  private pendingLazyLoads = new Map<string, Promise<string[]>>();
  private refreshBackoff = new Map<string, { providerId: string; definitionId: string; attempts: number; nextAttemptAt: number }>();
  private renderedBlocks = new Map<HTMLElement, RenderedProviderBlock>();
  private registerBlockLanguage?: (language: string) => void;
  private refreshingStaleDefinitions = false;
  private refreshDeferred = false;
  private onRefreshWaveComplete?: (tables: string[], loadMode: ProviderLoadMode) => Promise<void>;
  private onProviderTablesChanged?: (event: ProviderTablesChangedEvent) => void;

  public constructor(
    private database: ProviderDatabase, private thirdPartyEnabled: boolean, public readonly snapshots: ProviderSnapshotCoordinator,
    private readonly sourceExists: (path: string) => boolean, private remoteDataEnabled: boolean, private readonly noteContext: (path: string) => ContextProvider,
    private readonly noteBindings: (path: string) => Record<string, unknown> | undefined = () => undefined,
    private readonly attached?: AttachedDatabases
  ) {
    if (attached) attached.onStatusChange = id => {
      void this.rerenderProviderBlocksWhere(block => block.language === SQLITE_LANGUAGE
        && (!id || block.definitionId === sqliteIdentifierKey(id)));
    };
  }

  private get enabled(): boolean { return this.thirdPartyEnabled || this.remoteDataEnabled; }

  private isLazy(provider: VaultQueryTableProvider, definition: ProviderRefreshDefinition): boolean {
    return (definition.loadMode ?? provider.loadMode) === 'lazy';
  }

  private isEagerlyRefreshable(provider: VaultQueryTableProvider | undefined, runtime: RuntimeRefreshDefinition): provider is VaultQueryTableProvider {
    if (!provider || !this.isProviderEnabled(provider.id) || this.isLazy(provider, runtime.definition)) return false;

    return !runtime.parseError && !(runtime.error && !provider.definitionTables);
  }

  private definitionTableNames(provider: VaultQueryTableProvider, runtime: RuntimeRefreshDefinition): string[] {
    return runtime.definition.requestedTables ?? provider.tables.map(table => table.name);
  }

  private isProviderEnabled(providerId: string): boolean {
    return this.builtInProviders.has(providerId) ? this.remoteDataEnabled : this.thirdPartyEnabled;
  }

  private activeProviders(): VaultQueryTableProvider[] {
    return this.getRegisteredProviders().filter(provider => this.isProviderEnabled(provider.id));
  }

  public getRegisteredTableNames(): string[] {
    const names: string[] = [];

    for (const provider of this.providers.values()) {
      for (const table of provider.tables) {
        names.push(table.name);
      }
    }

    return [...new Set([...names, ...this.snapshots.names()])];
  }

  public hasRegisteredTable(name: string): boolean {
    this.registeredTableKeys ??= new Set(Array.from(this.providers.values()).flatMap(provider => provider.tables.map(table => sqliteIdentifierKey(table.name))));

    return this.registeredTableKeys.has(sqliteIdentifierKey(name)) || this.snapshots.owns(name);
  }

  public setRefreshDeferred(deferred: boolean): void {
    if (this.refreshDeferred === deferred) return;
    this.refreshDeferred = deferred;
    logger.debug(`Provider refresh ${deferred ? 'deferred during vault indexing' : 'enabled after vault indexing'}`);
  }

  public setOnRefreshWaveComplete(callback: (tables: string[], loadMode: ProviderLoadMode) => Promise<void>): void {
    this.onRefreshWaveComplete = callback;
  }

  public setOnProviderTablesChanged(callback: (event: ProviderTablesChangedEvent) => void): void {
    this.onProviderTablesChanged = callback;
  }

  public async setDatabase(database: ProviderDatabase): Promise<void> {
    this.database = database;
    if (!this.enabled) return;

    for (const provider of this.activeProviders()) {
      await this.createProviderTables(provider);
    }
  }

  public setEnabled(thirdPartyEnabled: boolean, remoteDataEnabled = this.remoteDataEnabled): void {
    if (this.thirdPartyEnabled === thirdPartyEnabled && this.remoteDataEnabled === remoteDataEnabled) return;
    logger.info(`Provider settings: thirdParty=${thirdPartyEnabled}, remoteData=${remoteDataEnabled}`);
    this.thirdPartyEnabled = thirdPartyEnabled;
    this.remoteDataEnabled = remoteDataEnabled;
    this.snapshots.setEnabled(this.enabled);

    if (!this.enabled) {
      this.clearTableDefinitions();
    } else {
      this.updateSnapshotDefinitions();
    }

    void this.rerenderProviderBlocksWhere(() => true);
  }

  public setBlockLanguageRegistrar(registerBlockLanguage: (language: string) => void): void {
    logger.info('Provider block language registrar attached');
    this.registerBlockLanguage = registerBlockLanguage;

    for (const language of this.providersByLanguage.keys()) {
      logger.info(`Registering existing provider block language after registrar attach: ${language}`);
      registerBlockLanguage(language);
    }
  }

  public hasProviderDefinitionDiscovery(): boolean {
    return this.enabled || Boolean(this.attached?.enabled);
  }

  public async discoverMissingDefinitionBlocks<T extends { path: string }>(files: readonly T[], read: (file: T) => Promise<string>, mayContainDefinitions: (file: T) => boolean): Promise<void> {
    if (!this.hasProviderDefinitionDiscovery()) return;
    const paths = new Set(files.map(file => file.path));

    for (const path of this.indexedBlocksByPath.keys()) {
      if (!paths.has(path)) this.removeProviderDefinitionBlocks(path);
    }

    for (const file of files) {
      if (this.indexedBlocksByPath.has(file.path)) continue;

      try {
        await this.indexProviderDefinitionBlocks(file.path, mayContainDefinitions(file) ? await read(file) : '');
      }
      catch (error) {
        this.removeProviderDefinitionBlocks(file.path);
        logger.warn(`Provider definition discovery failed for ${file.path}`, error);
      }
    }
  }

  public async registerProvider(provider: VaultQueryTableProvider, { builtIn = false }: { builtIn?: boolean } = {}): Promise<TableProviderRegistration> {
    if (!(builtIn ? this.remoteDataEnabled : this.thirdPartyEnabled)) {
      logger.warn(`registerTableProvider rejected because feature is disabled: provider=${provider.id}`);
      const feature = builtIn ? 'Remote CSV and JSON' : 'Provider tables';

      throw new Error(`${feature} are disabled in VaultQuery settings.`);
    }

    if (provider.definitionBlock?.language === SQLITE_LANGUAGE) throw new Error('The vaultquery-sqlite language is reserved.');
    this.validateProvider(provider);

    for (const table of provider.tables) {
      this.validateTable(table);
      providerForeignKeys(table, provider.tables);
    }

    for (const table of provider.tables) {
      if (this.snapshots.owns(table.name)) throw new Error(`Table name is reserved by a definition snapshot: ${table.name}.`);
    }

    const language = provider.definitionBlock.language;
    const owner = this.providersByLanguage.get(language);

    if (owner && owner.id !== provider.id) throw new Error(`Provider definition block language is already registered: ${language}`);

    const existing = this.providers.get(provider.id);

    if (existing) {
      if (this.builtInProviders.has(provider.id) !== builtIn) {
        throw new Error(`Provider id is already registered: ${provider.id}`);
      }

      this.unregisterProvider(existing.id);
    }

    const creation = this.createProviderTables(provider);

    this.pendingTables.set(creation, new Set(provider.tables.map(table => sqliteIdentifierKey(table.name))));

    try {
      await creation;
    } finally {
      this.pendingTables.delete(creation);
    }

    this.providers.set(provider.id, provider);
    if (builtIn) this.builtInProviders.add(provider.id);
    this.registeredTableKeys = undefined;

    this.providersByLanguage.set(language, provider);
    this.registerBlockLanguage?.(language);

    logger.info(`Provider registered: provider=${provider.id}, language=${language}, tables=${provider.tables.map(table => table.name).join(',')}`);

    await this.reprocessIndexedBlocksForLanguages([language]);

    return {
      providerId: provider.id,
      tables: [...new Set([...provider.tables.map(table => table.name), ...(provider.definitionTables
        ? this.snapshots.status().filter(status => status.providerId === provider.id).map(status => status.tableName) : [])])].map(name => ({ name })),
    };
  }

  public unregisterProvider(providerId: string): void {
    const provider = this.providers.get(providerId);

    if (!provider) return;

    if (this.sharedKeys.delete(providerId)) this.resetShared(providerId);
    this.providers.delete(providerId);
    this.builtInProviders.delete(providerId);
    this.registeredTableKeys = undefined;

    for (const [language, owner] of this.providersByLanguage) {
      if (owner === provider) this.providersByLanguage.delete(language);
    }

    this.updateSnapshotDefinitions();
    this.pruneRefreshBackoff();

    for (const status of this.tableStatus.values()) {
      if (status.providerId === providerId) {
        status.active = false;
      }
    }
  }

  private readonly sharedKeys = new Map<string, ProviderStorageKey>();
  private readonly conflicts = new Set<string>();

  private reconcileSharedStorage(): void {
    const choices = new Map<string, ProviderStorageKey | undefined>();

    this.conflicts.clear();

    for (const runtime of this.definitions.values()) {
      const id = runtime.providerId;

      if (runtime.parseError || !this.providers.has(id) || this.providers.get(id)?.definitionTables) continue;
      if (choices.has(id) && choices.get(id)?.fingerprint !== runtime.storageKey?.fingerprint) this.conflicts.add(id);
      choices.set(id, runtime.storageKey);
    }

    for (const id of new Set([...this.sharedKeys.keys(), ...choices.keys()])) {
      const key = choices.get(id);

      if (this.conflicts.has(id) || this.sharedKeys.get(id)?.fingerprint === key?.fingerprint) continue;
      this.resetShared(id);
      if (key) this.sharedKeys.set(id, key);
      else this.sharedKeys.delete(id);
    }
  }

  private resetShared(id: string): void {
    this.shared.delete(id);

    for (const [key, status] of this.tableStatus) {
      if (status.providerId !== id || !status.definitionId) continue;
      this.tableStatus.delete(key);
      this.refreshBackoff.delete(key);
      this.recentRefreshes.delete(this.definitionDuplicateKey(id, status.definitionId));
    }
  }

  private assertSharedChoice(id: string): void {
    if (this.conflicts.has(id)) throw new Error('All definitions of ' + id + ' must use the same storage and storageName.');
  }

  private async restoreShared(provider: VaultQueryTableProvider): Promise<void> {
    const id = provider.id;
    const key = this.sharedKeys.get(id);

    this.assertSharedChoice(id);
    if (!key || this.shared.has(id)) return;

    await this.sharedQueue.enqueue(async () => {
      if (this.shared.has(id) || this.sharedKeys.get(id) !== key) return;
      const saved = await this.snapshots.storage?.restore(key);

      if (!saved || this.sharedKeys.get(id) !== key) return;
      this.shared.set(id, saved);
      if (saved.shared?.fingerprint !== key.fingerprint) return;

      for (const row of saved.shared.refreshes) {
        const table = provider.tables.find(item => item.name === row.tableName);

        if (table) this.updateStatus(provider, row.definitionId, table, row);
      }
    });
  }

  private async saveShared(provider: VaultQueryTableProvider, runtime: RuntimeRefreshDefinition, updates: SharedRefresh[], write: (db: SharedWriter) => Promise<void>): Promise<void> {
    const id = provider.id;
    const key = this.sharedKeys.get(id);
    const current = () => this.providers.get(id) === provider && this.isProviderEnabled(id) && !this.conflicts.has(id)
      && this.sharedKeys.get(id) === key && this.definitions.has(this.runtimeKey(runtime));

    await this.sharedQueue.enqueue(async () => {
      const storage = this.snapshots.storage;

      if (!key || !current() || key.fingerprint !== runtime.storageKey?.fingerprint) throw new Error('Shared provider definition changed during refresh.');
      if (!storage || !('updateSharedImage' in this.database)) throw new Error('Provider storage is unavailable during indexing.');
      const previous = this.shared.get(id);
      const compatible = previous?.shared?.fingerprint === key.fingerprint;
      const input = compatible && previous ? new Uint8Array(await previous.image.file.arrayBuffer()) : undefined;
      const bytes = await this.database.updateSharedImage(input, async db => {
        if (!input) {
          for (const table of provider.tables) {
            await this.createProviderTable(db, table, providerForeignKeys(table, provider.tables));

            await this.installIndexes(db, table);
          }
        }

        await write(db);
      });
      const retained = compatible ? previous?.shared?.refreshes.filter(row => !updates.some(update =>
        update.tableName === row.tableName && update.definitionId === row.definitionId)) ?? [] : [];
      const saved = await storage.save(key, [], bytes, previous, current, { fingerprint: key.fingerprint, refreshes: [...retained, ...updates] });

      if (!current()) throw new Error('Shared provider definition changed during refresh.');
      this.shared.set(id, saved);
    });
  }

  public usesSharedStorage(table: string): boolean {
    return this.sharedKeys.size > 0 && this.activeProviders().some(provider => this.sharedKeys.has(provider.id)
      && provider.tables.some(item => sqliteIdentifierKey(item.name) === sqliteIdentifierKey(table)));
  }

  public sharedImages(names: readonly string[]): ProviderImage[] {
    if (!this.sharedKeys.size) return [];
    const images: ProviderImage[] = [];
    const referenced = new Set(names.map(sqliteIdentifierKey));

    for (const provider of this.activeProviders()) {
      const key = this.sharedKeys.get(provider.id);

      if (!key || !provider.tables.some(table => referenced.has(sqliteIdentifierKey(table.name)))) continue;
      this.assertSharedChoice(provider.id);
      const saved = this.shared.get(provider.id);

      if (!saved || saved.shared?.fingerprint !== key.fingerprint) throw new Error('Refresh the shared provider first: ' + provider.id);
      const alias = '_vq_provider_db_' + saved.image.id.replace(/-/g, '');
      const views = provider.tables.map(({ name }) => ({
        name, sql: 'CREATE VIEW ' + quoteValidatedIdentifier(name) + ' AS SELECT * FROM ' + quoteValidatedIdentifier(alias) + '.' + quoteValidatedIdentifier(name),
      }));

      images.push({ ...saved.image, alias, views });
    }

    return images;
  }

  public async clearDiskStorage(): Promise<void> {
    await this.sharedQueue.enqueue(async () => {
      await this.snapshots.clearProviderDiskStorage();

      for (const [id, key] of this.sharedKeys) {
        if (key.memory) continue;
        this.resetShared(id);
        this.sharedKeys.set(id, { ...key });
      }
    });
  }

  public getStatus(providerId?: string): TableProviderStatus[] {
    if (!this.enabled) return [];

    return [...this.tableStatus.values(), ...this.snapshots.status()]
      .filter(status => this.isProviderEnabled(status.providerId) && (!providerId || status.providerId === providerId))
      .map(status => {
        const key = this.sharedKeys.get(status.providerId);

        return key ? { ...status, storage: key.memory ? 'memory' : 'disk', storageName: key.group, storageBytes: this.shared.get(status.providerId)?.image.size } : { ...status };
      });
  }

  public getRegisteredProviders(): VaultQueryTableProvider[] {
    return Array.from(this.providers.values());
  }

  public getProviderDefinitionCompletions(language: string): ProviderDefinitionCompletionConfig | null {
    if (language === SQLITE_LANGUAGE) return databaseCompletions;
    const provider = this.providersByLanguage.get(language);

    if (!provider || !this.isProviderEnabled(provider.id)) return null;
    const config = provider.definitionBlock.completions;

    return storageCompletions(config);
  }

  public getDeclaredTables(): ProviderTableDefinition[] {
    if (!this.enabled) return [];

    return [...this.activeProviders().flatMap((provider) => provider.tables), ...this.snapshots.declaredTables()];
  }

  public getSchemaTables(): SchemaTable[] {
    if (!this.enabled) return [];

    const tables: SchemaTable[] = [];

    for (const provider of this.activeProviders()) {
      if (provider.definitionTables) continue;

      for (const table of provider.tables) {
        const statusRows = this.getStatus(provider.id).filter(status => status.tableName === table.name);

        const latestRefresh = statusRows
          .map(status => status.lastRefreshAt)
          .filter((value): value is number => typeof value === 'number')
          .sort((a, b) => b - a)[0];

        const rowCount = statusRows.reduce((sum, status) => Math.max(sum, status.rowCount), 0);

        const details = [`Provider: ${provider.displayName}`, `Rows: ${rowCount}`];

        if (latestRefresh) details.push(`Last refresh: ${new Date(latestRefresh).toLocaleString()}`);
        if (table.defaultStaleAfterMs) details.push(`TTL: ${this.formatDuration(table.defaultStaleAfterMs)}`);
        tables.push({ name: table.name, description: table.description, isView: false, notes: [],
          section: `Third-party provider tables: ${provider.displayName}`, details,
          columns: table.columns.map(column => ({ name: column.name,
            type: `${column.type}${column.nullable ? ' NULL' : ''}`, description: column.description ?? '' })),
        });
      }
    }

    const snapshots = this.snapshots.names().flatMap(name => {
      const record = this.snapshots.ready(name);

      return record ? [record] : [];
    });

    return [...tables, ...snapshotSchemaTables(snapshots)];
  }

  private hasRuntimeDefinitionsForPath(path: string): boolean {
    for (const runtime of this.definitions.values()) {
      if (runtime.sourcePath === path) return true;
    }

    return false;
  }

  public async indexProviderDefinitionBlocks(path: string, content: string): Promise<void> {
    if (!this.hasProviderDefinitionDiscovery()) {
      this.removeProviderDefinitionBlocks(path);

      return;
    }

    const previousBlocks = this.indexedBlocksByPath.get(path) ?? [];

    const hadDefinitions = previousBlocks.some(block => this.providersByLanguage.has(block.language))
      || this.hasRuntimeDefinitionsForPath(path);

    const needsReconciliation = this.snapshots.needsPathReconciliation(path);
    const blocks = this.extractFencedCodeBlocks(path, content);

    this.attached?.index(path, blocks);

    if (hadDefinitions) this.removeRuntimeDefinitionsForPath(path);
    this.indexedBlocksByPath.set(path, blocks);
    const providerBlocks = blocks.filter(block => this.providersByLanguage.has(block.language));

    if (providerBlocks.length > 0) {
      logger.info(`Indexed provider definition block(s): path=${path}, count=${providerBlocks.length}, languages=${providerBlocks.map(block => block.language).join(',')}`);
    }

    const runtimes: RuntimeRefreshDefinition[] = [];

    for (const block of providerBlocks) {
      const runtime = await this.processIndexedBlock(block);

      if (runtime) {
        runtimes.push(runtime);
      }
    }

    if (hadDefinitions || providerBlocks.length) {
      this.recomputeDuplicateDefinitions();
      this.pruneRefreshBackoff();
    }

    if (hadDefinitions || providerBlocks.length || needsReconciliation) await this.snapshots.reconcile(path);
    await this.refreshIndexedDefinitions(runtimes, false);

    await this.rerenderProviderBlocksForPath(path);
  }

  public removeProviderDefinitionBlocks(path: string): void {
    this.attached?.index(path, []);
    this.indexedBlocksByPath.delete(path);
    this.removeRuntimeDefinitionsForPath(path);
    this.recomputeDuplicateDefinitions();
    this.pruneRefreshBackoff();
    void this.snapshots.reconcile(path, this.sourceExists(path)).catch(error => logger.error('Provider snapshot removal failed', error));
    this.removeRenderedProviderBlocksForPath(path);
  }

  public clearProviderDefinitionBlocks(): void {
    this.attached?.clearNotes();
    this.clearTableDefinitions();
  }

  private clearTableDefinitions(): void {
    this.indexedBlocksByPath.clear();
    this.definitions.clear();
    this.duplicateDefinitionKeys.clear();
    this.reconcileSharedStorage();
    this.updateSnapshotDefinitions();
    this.pruneRefreshBackoff();
  }

  public async renderDefinitionBlock(language: string, source: string, container: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
    const owner = new MarkdownRenderChild(container);
    const block = { language, source, sourcePath: ctx.sourcePath, owner };

    this.renderedBlocks.set(container, block);
    owner.register(() => {
      if (this.renderedBlocks.get(container)?.owner === owner) this.renderedBlocks.delete(container);
    });
    ctx.addChild(owner);

    await this.paintDefinitionBlock(container, block);
  }

  private async paintDefinitionBlock(container: HTMLElement, block: RenderedProviderBlock): Promise<void> {
    const { language, source, sourcePath } = block;

    container.empty();
    container.addClass('vaultquery-container');
    container.removeClass('vaultquery-provider-definition-container');

    if (language === SQLITE_LANGUAGE) return this.paintDatabaseBlock(container, block);
    const provider = this.providersByLanguage.get(language);

    if (!this.enabled || provider && !this.isProviderEnabled(provider.id)) {
      logger.warn(`Provider definition render skipped because feature is disabled: language=${language}, sourcePath=${sourcePath}`);
      const feature = provider && this.builtInProviders.has(provider.id) ? 'Remote CSV and JSON' : 'Provider tables';

      renderProviderBlockMessage(container, `${feature} disabled`, `${feature} are disabled in VaultQuery settings.`);

      return;
    }

    if (!provider) {
      renderProviderBlockMessage(container, 'Provider not registered', language);

      return;
    }

    const blockHash = hashString(source);
    const blockIndex = this.findBlockIndex(sourcePath, language, blockHash);

    const context: ProviderDefinitionBlockContext = {
      path: sourcePath,
      blockIndex: blockIndex ?? -1,
      blockHash,
    };

    let parsed: ParsedProviderDefinition;

    try {
      parsed = await this.parseDefinition(provider, source, context);
    } catch (error) {
      if (this.renderedBlocks.get(container) !== block) return;
      logger.error(`Provider definition parse failed: provider=${provider.id}, language=${language}, sourcePath=${sourcePath}`, error);

      renderProviderError(container, `${provider.displayName} definition error`, error, async () => {
        await this.rerenderProviderBlock(container, block);
      });

      return;
    }

    if (this.renderedBlocks.get(container) !== block) return;
    const runtime = blockIndex !== null
      ? this.storeRuntimeDefinition(provider, source, parsed)
      : this.createRuntimeDefinition(provider, source, parsed);

    block.providerId = runtime.providerId;
    block.definitionId = runtime.definition.id;

    if (blockIndex !== null) {
      this.recomputeDuplicateDefinitions();
    }

    logger.debug(`Provider definition block rendered: provider=${runtime.providerId}, language=${language}, sourcePath=${sourcePath}, connected=${container.isConnected}`);
    this.renderRuntimeDefinition(container, runtime);
  }

  public async refreshDefinition(providerId: string, definitionId: string, forceRefresh = false): Promise<string[]> {
    if (!this.isProviderEnabled(providerId)) {
      const feature = this.builtInProviders.has(providerId) ? 'Remote CSV and JSON' : 'Provider tables';

      throw new Error(`${feature} are disabled in VaultQuery settings.`);
    }

    const provider = this.providers.get(providerId);

    if (!provider) {
      throw new Error(`Provider is not registered: ${providerId}`);
    }

    const runtime = Array.from(this.definitions.values())
      .find(definition => definition.providerId === providerId && definition.definition.id === definitionId);

    if (!runtime) {
      throw new Error(`Refresh definition not found: ${definitionId}`);
    }

    const duplicateKey = this.definitionDuplicateKey(providerId, definitionId);

    if (this.duplicateDefinitionKeys.has(duplicateKey)) {
      throw new Error(`Duplicate refresh definition id: ${definitionId}`);
    }

    for (const block of this.renderedBlocks.values()) {
      if (block.providerId !== providerId || block.definitionId !== definitionId || !block.badges) continue;

      for (const [badge, status] of block.badges) {
        badge.setText(providerStatusLabel(status, false, true));
        badge.removeClass('is-error');
        badge.addClass('is-ok');
      }
    }

    if (provider.definitionTables) {
      try {
        const changedTables = await this.snapshots.refresh(provider, runtime, forceRefresh);

        runtime.error = undefined;
        await this.rerenderProviderBlocks(providerId, definitionId);
        if (changedTables.length) this.onProviderTablesChanged?.({ providerId, definitionId, tables: changedTables });

        return changedTables;
      }
      catch (error) {
        runtime.error = getErrorMessage(error);
        await this.rerenderProviderBlocks(providerId, definitionId);

        throw error;
      }
    }

    await this.restoreShared(provider);
    const key = this.runtimeKey(runtime);

    if (!this.isLazy(provider, runtime.definition)) return this.refreshStaticDefinition(provider, runtime, key, 'eager');
    const pending = this.pendingLazyLoads.get(key);

    if (pending) return pending;
    const load = this.refreshStaticDefinition(provider, runtime, key, 'lazy');

    this.pendingLazyLoads.set(key, load);

    try {
      return await load;
    } finally {
      if (this.pendingLazyLoads.get(key) === load) this.pendingLazyLoads.delete(key);
    }
  }

  private async refreshStaticDefinition(provider: VaultQueryTableProvider, runtime: RuntimeRefreshDefinition, key: string, loadMode: ProviderLoadMode): Promise<string[]> {
    const providerId = provider.id;
    const definitionId = runtime.definition.id;
    const lazy = loadMode === 'lazy';
    const replaceable = Boolean(runtime.storageKey) || lazy || Boolean(provider.definitionBlock.noteParameters);

    const superseded = (): boolean => replaceable && !(this.providers.get(providerId) === provider && this.isProviderEnabled(providerId)
      && this.definitions.get(key)?.definition.id === definitionId && !this.isDuplicateRuntimeDefinition(runtime));

    try {
      const fetchStartedAt = performance.now();

      const result = await provider.refresh({
        providerId,
        definitionId,
        requestedTables: runtime.definition.requestedTables,
        request: runtime.definition.request,
        existingStatus: this.getStatus(providerId),
      });

      const fetchMs = performance.now() - fetchStartedAt;

      const materializeStartedAt = performance.now();

      if (superseded()) throw new Error(`Provider definition changed while loading: ${definitionId}`);
      await this.materializeRefreshResult(provider, runtime, result);
      const materializeMs = performance.now() - materializeStartedAt;

      logger.debug(`Provider refresh phases: provider=${providerId}, definition=${definitionId}, fetchMs=${Math.round(fetchMs)}, materializeMs=${Math.round(materializeMs)}, tables=${Object.entries(result.tables).map(([tableName, tableRows]) => `${tableName}:${tableRows.rows.length}`).join(',')}`);

      this.recentRefreshes.set(this.definitionDuplicateKey(providerId, definitionId), {
        refreshedAt: Date.now(),
        blockHash: runtime.blockHash,
      });

      runtime.error = undefined;
      await this.rerenderProviderBlocks(providerId, definitionId);
      const changedTables = Object.keys(result.tables);

      this.onProviderTablesChanged?.({
        providerId,
        definitionId,
        tables: changedTables,
      });

      if (lazy || !this.refreshingStaleDefinitions) {
        await this.finishRefreshWave(changedTables, loadMode);
      }

      return changedTables;
    } catch (error) {
      if (superseded()) throw error;
      const message = getErrorMessage(error);

      logger.error('Provider refresh failed', { provider: providerId, definition: definitionId, error: message });

      runtime.error = message;

      for (const table of provider.tables) {
          this.updateStatus(provider, runtime.definition.id, table, { lastError: message });
          this.recordUnproductiveRefresh(provider.id, runtime.definition.id, table.name, 'refresh failed');
      }

      await this.rerenderProviderBlocks(providerId, definitionId);

      throw error;
    }
  }

  public async refreshStaleDefinitions(): Promise<void> {
    if (!this.enabled) return;

    if (this.refreshDeferred) {
      logger.debug('Provider TTL refresh deferred until vault indexing completes');

      return;
    }

    if (this.refreshingStaleDefinitions) return;

    this.refreshingStaleDefinitions = true;
    const changedTables = new Set<string>();

    try {
      const now = Date.now();

      const refreshes: Array<() => Promise<void>> = [];

      for (const runtime of this.definitions.values()) {
        const provider = this.providers.get(runtime.providerId);

        if (!this.isEagerlyRefreshable(provider, runtime)) continue;

        const duplicateKey = this.definitionDuplicateKey(runtime.providerId, runtime.definition.id);

        if (this.duplicateDefinitionKeys.has(duplicateKey)) continue;

        if (!await this.needsRefresh(provider, runtime, now)) continue;

        refreshes.push(async () => {
          try {
            const refreshedTables = await this.refreshDefinition(runtime.providerId, runtime.definition.id);

            for (const tableName of refreshedTables) {
              changedTables.add(tableName);
            }
          } catch (error) {
            logger.error('Provider refresh failed', refreshErrorDetails(runtime, error));
          }
        });
      }

      let nextIndex = 0;

      const worker = async (): Promise<void> => {
        while (nextIndex < refreshes.length) {
          await refreshes[nextIndex++]();
        }
      };

      const workerCount = Math.min(PROVIDER_REFRESH_CONCURRENCY, refreshes.length);

      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      await this.finishRefreshWave(Array.from(changedTables));
    } finally {
      this.refreshingStaleDefinitions = false;
    }
  }

  private async finishRefreshWave(tables: string[], loadMode: ProviderLoadMode = 'eager'): Promise<void> {
    tables = tables.filter(table => !this.snapshots.owns(table));
    if (tables.length === 0) return;

    await this.onRefreshWaveComplete?.(tables, loadMode);
  }

  private providerIndexSql(table: ProviderTableDefinition, index: ProviderIndexDefinition, ifMissing: boolean): string {
    const prefix = `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${ifMissing ? 'IF NOT EXISTS ' : ''}`;

    return `${prefix}${quoteValidatedIdentifier(index.name)} ON ${quoteValidatedIdentifier(table.name)} (${providerIndexColumns(index)})`;
  }

  private async retireProviderIndexes(table: ProviderTableDefinition, retired: ProviderIndexDefinition[]): Promise<void> {
    const rows = await this.database.all("SELECT name, sql FROM main.sqlite_schema WHERE type = 'index' AND tbl_name = ?", [table.name]);

    for (const index of retired) {
      const expected = this.providerIndexSql(table, index, false);

      if (rows.some(row => row.name === index.name && row.sql === expected)) {
        await this.database.run(`DROP INDEX IF EXISTS main.${quoteValidatedIdentifier(index.name)}`);
      }
    }
  }

  private async createProviderTables(provider: VaultQueryTableProvider): Promise<void> {
    if (!provider.tables.length) return;
    await this.database.withTx(() => this.installProviderTables(provider));
    for (const table of provider.tables) this.updateStatus(provider, undefined, table, { active: true });
  }

  private async installProviderTables(provider: VaultQueryTableProvider): Promise<void> {
    const copies: { table: string; temporary: string; columns: string }[] = [];

    for (const table of provider.tables) {
      const constraints = providerForeignKeys(table, provider.tables);
      const name = quoteValidatedIdentifier(table.name);
      let create = true;

      if (await relationExists(this.database, table.name)) {
        try {
          await this.ensureCompatibleTableSchema(provider, table);
          create = false;
        } catch (error) {
          logger.warn(`Recreating incompatible provider table: provider=${provider.id}, table=${table.name}`, error);
        }

        if (!create) {
          const stored = (await this.database.all('SELECT sql FROM main.sqlite_schema WHERE type = \'table\' AND name = ?', [table.name]))[0]?.sql;
          const declared = constraints.join(', ');
          const existing = typeof stored === 'string' ? stored.match(/FOREIGN KEY .*?(?=\)$)/i)?.[0] ?? '' : '';

          if (existing !== declared) {
            const temporary = quoteValidatedIdentifier('_vq_fk_' + table.name);
            const columns = table.columns.map(column => quoteValidatedIdentifier(column.name)).join(', ');

            await this.database.run(`CREATE TEMP TABLE ${temporary} AS SELECT ${columns} FROM main.${name}`);
            copies.push({ table: name, temporary, columns });
            create = true;
          }
        }

        if (create) await this.database.run(`DROP TABLE IF EXISTS main.${name}`);
      }

      if (create) await this.createProviderTable(this.database, table, constraints);

      await this.installIndexes(this.database, table);
      if (table.retiredIndexes?.length) await this.retireProviderIndexes(table, table.retiredIndexes);
    }

    for (const { table, temporary, columns } of copies) {
      await this.database.run(`INSERT INTO main.${table} (${columns}) SELECT ${columns} FROM temp.${temporary}`);

      await this.database.run(`DROP TABLE temp.${temporary}`);
    }

    await this.checkProviderKeys(provider);
  }

  private async installIndexes(db: SharedWriter, table: ProviderTableDefinition): Promise<void> {
    for (const index of table.indexes ?? []) {
      validateSqlIdentifier(index.name, 'index name');

      for (const column of index.columns) {
        this.ensureTableColumn(table, column);
      }

      await db.run(this.providerIndexSql(table, index, true));
    }
  }

  private async checkProviderKeys(provider: VaultQueryTableProvider): Promise<void> {
    for (const table of provider.tables) {
      if (!table.foreignKeys?.length) continue;
      const invalid = await this.database.all("SELECT 1 FROM pragma_foreign_key_check(?, 'main') LIMIT 1", [table.name]);

      if (invalid.length) throw new ProviderForeignKeyError(`Foreign key constraint failed for ${table.name}.`);
    }
  }

  private async createProviderTable(db: SharedWriter, table: ProviderTableDefinition, constraints: string[]): Promise<void> {
    const columnsSql = table.columns.map(column => this.columnSql(column)).join(', ');

    const primaryKeySql = table.primaryKey.length > 0
      ? `, PRIMARY KEY (${table.primaryKey.map(column => quoteValidatedIdentifier(column)).join(', ')})`
      : '';

    const foreignKeySql = constraints.length ? ', ' + constraints.join(', ') : '';

    await db.run(`CREATE TABLE ${quoteValidatedIdentifier(table.name)} (${columnsSql}${primaryKeySql}${foreignKeySql})`);
  }

  private async ensureCompatibleTableSchema(provider: VaultQueryTableProvider, table: ProviderTableDefinition): Promise<void> {
    const existingRows = await this.database.all(`PRAGMA table_info(${quoteValidatedIdentifier(table.name)})`);
    const existingByName = new Map(existingRows.map(row => [String(row.name), row]));
    const errors: string[] = [];

    for (const column of table.columns) {
      const existing = existingByName.get(column.name);

      if (!existing) {
        errors.push(`missing column ${column.name}`);
        continue;
      }

      const existingType = formatUnknownValue(existing.type).toUpperCase();

      if (existingType !== column.type) {
        errors.push(`column ${column.name} has type ${existingType || '(none)'}, expected ${column.type}`);
      }

      if (column.nullable === false && Number(existing.notnull ?? 0) !== 1 && !table.primaryKey.includes(column.name)) {
        errors.push(`column ${column.name} is nullable, expected NOT NULL`);
      }
    }

    const primaryKeyOrder = existingRows
      .filter(row => Number(row.pk ?? 0) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map(row => String(row.name));

    if (primaryKeyOrder.join('\u0000') !== table.primaryKey.join('\u0000')) {
      errors.push(`primary key is (${primaryKeyOrder.join(', ')}), expected (${table.primaryKey.join(', ')})`);
    }

    if (errors.length > 0) {
      const message = `Third-party provider table schema mismatch for ${table.name}: ${errors.join('; ')}. Rebuild or migrate the table before registering ${provider.id}.`;

      this.updateStatus(provider, undefined, table, {
        active: false,
        lastError: message,
      });

      throw new Error(message);
    }
  }

  private async materializeRefreshResult(provider: VaultQueryTableProvider, runtime: RuntimeRefreshDefinition, result: ProviderRefreshResult): Promise<void> {
    if (result.snapshots?.length || result.unchangedSnapshots?.length) throw new Error('Provider did not opt into definition snapshots.');
    const tableByName = new Map(provider.tables.map(table => [table.name, table]));
    const refreshedAt = Date.now();

    const write = async (db: SharedWriter) => {
      for (const [tableName, tableRows] of Object.entries(result.tables)) {
        const table = tableByName.get(tableName);

        if (!table) {
          throw new Error(`Provider ${provider.id} returned unknown table: ${tableName}`);
        }

        if (tableRows.replaceWhere) {
          await this.deleteRows(db, table, tableRows.replaceWhere);
        }

        await this.upsertRows(db, table, tableRows.rows);
      }
    };
    const updates: SharedRefresh[] = [];

    for (const [tableName, tableRows] of Object.entries(result.tables)) {
      const table = tableByName.get(tableName);

      if (!table) continue;
      const dataAsOf = typeof tableRows.asOf === 'number' && Number.isFinite(tableRows.asOf)
        ? tableRows.asOf
        : undefined;

      const expiresAt = typeof tableRows.expiresAt === 'number' && Number.isFinite(tableRows.expiresAt)
        ? tableRows.expiresAt
        : table.defaultStaleAfterMs ? refreshedAt + table.defaultStaleAfterMs : undefined;

      updates.push({
        definitionId: runtime.definition.id, tableName, definitionBlockHash: runtime.blockHash,
        rowCount: tableRows.rows.length, dataAsOf, lastRefreshAt: refreshedAt, expiresAt,
      });
    }

    if (runtime.storageKey) {
      await this.saveShared(provider, runtime, updates, write);
    } else {
      await this.database.withTx(async () => {
        await write(this.database);
        if (provider.tables.some(table => table.foreignKeys?.length)
          && !(await this.database.all('PRAGMA foreign_keys'))[0]?.foreign_keys) await this.checkProviderKeys(provider);
      });
    }

    for (const update of updates) {
      const { expiresAt } = update;
      const table = tableByName.get(update.tableName);

      if (!table) continue;
      this.updateStatus(provider, runtime.definition.id, table, { ...update, lastError: undefined, active: true });

      const key = this.statusKey(provider.id, runtime.definition.id, table.name);

      if (expiresAt !== undefined && expiresAt <= refreshedAt) {
        this.recordUnproductiveRefresh(provider.id, runtime.definition.id, table.name, 'refreshed data is already expired');
      } else {
        this.refreshBackoff.delete(key);
      }
    }
  }

  private async upsertRows(db: SharedWriter, table: ProviderTableDefinition, rows: Record<string, ProviderRowValue>[]): Promise<void> {
    if (rows.length === 0) return;

    const columnNames = table.columns.map(column => column.name);

    const rowsByColumnShape = new Map<string, { columns: string[]; params: SqlParam[][] }>();

    for (const row of rows) {
      const rowColumns = columnNames.filter(column => Object.prototype.hasOwnProperty.call(row, column));

      if (rowColumns.length === 0) continue;

      for (const pk of table.primaryKey) {
        if (!rowColumns.includes(pk)) {
          throw new Error(`Provider row for ${table.name} is missing primary key column: ${pk}`);
        }
      }

      const params = rowColumns.map(column => this.toSqlParam(row[column]));
      const shapeKey = rowColumns.join('\u0000');
      const group = rowsByColumnShape.get(shapeKey);

      if (group) {
        group.params.push(params);
      } else {
        rowsByColumnShape.set(shapeKey, { columns: rowColumns, params: [params] });
      }
    }

    for (const { columns, params } of rowsByColumnShape.values()) {
      const quotedColumns = columns.map(column => quoteValidatedIdentifier(column)).join(', ');
      const updateColumns = columns.filter(column => !table.primaryKey.includes(column));
      const conflictColumns = table.primaryKey.map(column => quoteValidatedIdentifier(column)).join(', ');

      const conflictAction = updateColumns.length > 0
        ? `DO UPDATE SET ${updateColumns.map(column => `${quoteValidatedIdentifier(column)} = excluded.${quoteValidatedIdentifier(column)}`).join(', ')}`
        : 'DO NOTHING';

      await insertRowsChunked(
        db,
        placeholders => `INSERT INTO main.${quoteValidatedIdentifier(table.name)} (${quotedColumns}) VALUES ${placeholders} ON CONFLICT (${conflictColumns}) ${conflictAction}`,
        params,
        columns.length
      );
    }
  }

  private async deleteRows(db: SharedWriter, table: ProviderTableDefinition, where: Record<string, ProviderRowValue>): Promise<void> {
    const columnNames = table.columns.map(column => column.name);
    const columnSet = new Set(columnNames);
    const whereColumns = Object.keys(where).filter(column => columnSet.has(column));

    if (whereColumns.length === 0) {
      throw new Error(`Provider replacement for ${table.name} must specify at least one declared column.`);
    }

    const whereSql = whereColumns.map(column => `${quoteValidatedIdentifier(column)} = ?`).join(' AND ');
    const params = whereColumns.map(column => this.toSqlParam(where[column]));

    await db.run(`DELETE FROM main.${quoteValidatedIdentifier(table.name)} WHERE ${whereSql}`, params);
  }

  private async reprocessIndexedBlocksForLanguages(languages: string[]): Promise<void> {
    const runtimes: RuntimeRefreshDefinition[] = [];
    let scanned = 0;

    for (const blocks of this.indexedBlocksByPath.values()) {
      for (const block of blocks) {
        if (languages.includes(block.language)) {
          scanned++;
          const runtime = await this.processIndexedBlock(block);

          if (runtime) {
            runtimes.push(runtime);
          }
        }
      }
    }

    logger.debug(`Reprocessed indexed provider definition blocks: languages=${languages.join(',')}, scanned=${scanned}, runtimes=${runtimes.length}`);
    this.recomputeDuplicateDefinitions();

    for (const path of new Set(runtimes.map(runtime => runtime.sourcePath))) {
      await this.snapshots.reconcile(path);
    }

    await this.refreshIndexedDefinitions(runtimes);

    await this.rerenderProviderBlocksWhere(block => languages.includes(block.language));
  }

  private async parseDefinition(provider: VaultQueryTableProvider, source: string, context: ProviderDefinitionBlockContext): Promise<ParsedProviderDefinition> {
    const block = provider.definitionBlock;

    const parse = async (ctx: ProviderDefinitionBlockContext) => {
      const input = ctx.resolveNoteText ? await resolveProviderNames(source, ctx.resolveNoteText) : source;
      const options = splitStorage(input);
      const definition = await block.parse(options.body, ctx);
      const storageKey = await providerStorageKey(provider.id, provider.definitionTables ? definition : {
        id: '', requestedTables: provider.tables.map(table => table.name), request: { tables: provider.tables },
      }, options);

      return { definition, storageKey };
    };

    if (!block.noteParameters || !hasNotePlaceholders(source)) return { ...await parse(context), context };

    const parameters = provider.definitionTables && referencesRoot(source, 'parameter')
      ? { source, values: this.noteBindings(context.path) } : undefined;
    const resolve = noteTextResolver(this.noteContext(context.path), parameters && (parameters.values ?? {}));
    const inputs: string[] = [];

    const parsed = await parse({
      ...context,
      async resolveNoteText(text, format, render) {
        const value = await resolve(text, format, render);

        if (hasPlaceholders(text) && !provider.definitionTables) inputs.push(value);

        return value;
      },
    });

    return { ...parsed, parameters, context: inputs.length ? { ...context, blockHash: hashString(JSON.stringify([context.blockHash, inputs])) } : context };
  }

  private async processIndexedBlock(block: IndexedProviderDefinitionBlock): Promise<RuntimeRefreshDefinition | null> {
    const provider = this.providersByLanguage.get(block.language);

    if (!provider || !this.isProviderEnabled(provider.id)) {
      return null;
    }

    try {
      const parsed = await this.parseDefinition(provider, block.source, {
        path: block.path,
        blockIndex: block.blockIndex,
        blockHash: block.blockHash,
      });

      return this.storeRuntimeDefinition(provider, block.source, parsed);
    } catch (error) {
      logger.error(`Indexed provider definition parse failed: provider=${provider.id}, language=${block.language}, path=${block.path}, blockIndex=${block.blockIndex}`, error);
      const key = this.runtimeDefinitionKey(provider.id, block.path, block.blockIndex, block.blockHash);

      const runtime: RuntimeRefreshDefinition = {
        providerId: provider.id,
        providerDisplayName: provider.displayName,
        language: block.language,
        sourcePath: block.path,
        blockIndex: block.blockIndex,
        blockHash: block.blockHash,
        definition: {
          id: `${block.path}:${block.blockIndex}`,
          request: {},
        },
        error: getErrorMessage(error),
        parseError: true,
      };

      this.definitions.set(key, runtime);

      return runtime;
    }
  }

  private async refreshIndexedDefinitions(runtimes: RuntimeRefreshDefinition[], waitForSnapshots = true): Promise<void> {
    if (this.refreshDeferred) {
      if (runtimes.length > 0) {
        logger.debug(`Queued provider definition refresh runtime(s) until vault indexing completes: count=${runtimes.length}`);
      }

      return;
    }

    const now = Date.now();

    for (const runtime of runtimes) {
      const provider = this.providers.get(runtime.providerId);

      if (!this.isEagerlyRefreshable(provider, runtime)) continue;

      const duplicateKey = this.definitionDuplicateKey(runtime.providerId, runtime.definition.id);

      if (this.duplicateDefinitionKeys.has(duplicateKey)) {
        continue;
      }

      if (!await this.needsRefresh(provider, runtime, now)) {
        continue;
      }

      try {
        const refresh = this.refreshDefinition(runtime.providerId, runtime.definition.id);

        if (provider.definitionTables && !waitForSnapshots) {
          void refresh.catch(error => logger.error('Provider refresh failed', refreshErrorDetails(runtime, error)));
        } else await refresh;
      } catch (error) {
        logger.error('Provider refresh failed while indexing', refreshErrorDetails(runtime, error));
      }
    }
  }

  private async rerenderProviderBlocks(providerId: string, definitionId: string): Promise<void> {
    await this.rerenderProviderBlocksWhere(block => block.providerId === providerId && block.definitionId === definitionId);
  }

  public async rerenderSnapshotBlocks(): Promise<void> {
    await this.rerenderProviderBlocksWhere(block => Boolean(block.providerId && this.providers.get(block.providerId)?.definitionTables));
  }

  public async rerenderProviderBlocksForPath(path: string): Promise<void> {
    await this.rerenderProviderBlocksWhere(block => block.sourcePath === path);
  }

  private async rerenderProviderBlocksWhere(predicate: (block: RenderedProviderBlock) => boolean): Promise<void> {
    const blocks = Array.from(this.renderedBlocks.entries())
      .filter(([, block]) => predicate(block));

    if (blocks.length === 0) return;

    logger.debug(`Rerendering provider blocks: matched=${blocks.length} of ${this.renderedBlocks.size} tracked${blocks.map(([container, block]) => `; ${block.language} in ${block.sourcePath} connected=${container.isConnected}`).join('')}`);

    await Promise.all(blocks.map(([container, block]) => this.rerenderProviderBlock(container, block)));
  }

  private async rerenderProviderBlock(container: HTMLElement, block: RenderedProviderBlock): Promise<void> {
    if (this.renderedBlocks.get(container) !== block) return;
    const source = this.findCurrentIndexedBlock(block)?.source ?? block.source;
    const next = { language: block.language, source, sourcePath: block.sourcePath, owner: block.owner };

    this.renderedBlocks.set(container, next);

    await this.paintDefinitionBlock(container, next);
  }

  private recordUnproductiveRefresh(providerId: string, definitionId: string, tableName: string, reason: string): void {
    const key = this.statusKey(providerId, definitionId, tableName);
    const attempts = (this.refreshBackoff.get(key)?.attempts ?? 0) + 1;
    const wait = Math.min(REFRESH_BACKOFF_BASE_MS * 2 ** (attempts - 1), REFRESH_BACKOFF_MAX_MS);

    this.refreshBackoff.set(key, { providerId, definitionId, attempts, nextAttemptAt: Date.now() + wait });
    logger.debug(`Provider refresh backing off (${reason}): key=${key}, attempts=${attempts}, waitMs=${wait}`);
  }

  private async needsRefresh(provider: VaultQueryTableProvider, runtime: RuntimeRefreshDefinition, now: number): Promise<boolean> {
    try {
      await this.restoreShared(provider);
    } catch (error) {
      runtime.error = getErrorMessage(error);

      return false;
    }

    return this.shouldRefreshRuntimeDefinition(provider, runtime, now);
  }

  private shouldRefreshRuntimeDefinition(provider: VaultQueryTableProvider, runtime: RuntimeRefreshDefinition, now: number): boolean {
    if (provider.definitionTables) return this.snapshots.stale(runtime, now);
    const recent = this.recentRefreshes.get(this.definitionDuplicateKey(runtime.providerId, runtime.definition.id));

    if (recent && recent.blockHash === runtime.blockHash && now - recent.refreshedAt < RECENT_REFRESH_SKIP_MS) {
      return false;
    }

    const requestedTables = this.definitionTableNames(provider, runtime);
    const tableByName = new Map(provider.tables.map(table => [table.name, table]));

    for (const tableName of requestedTables) {
      const table = tableByName.get(tableName);

      if (!table) continue;

      const key = this.statusKey(provider.id, runtime.definition.id, table.name);
      const status = this.tableStatus.get(key);
      const backoff = this.refreshBackoff.get(key);
      const definitionChanged = Boolean(status?.lastRefreshAt) && status?.definitionBlockHash !== runtime.blockHash;

      if (definitionChanged) {
        this.refreshBackoff.delete(key);
      }
      else if (backoff && backoff.nextAttemptAt > now) {
        continue;
      }

      let reason: string | null = null;

      if (!status?.lastRefreshAt) {
        reason = 'no refresh recorded';
      } else if (definitionChanged) {
        reason = 'definition block changed';
      } else if (status.expiresAt && status.expiresAt <= now) {
        reason = 'data expired';
      } else if (table.defaultStaleAfterMs && !status.expiresAt) {
        reason = 'stale policy without recorded expiry';
      }

      if (reason) {
        logger.debug(`Provider refresh needed (${reason}): provider=${runtime.providerId}, definition=${runtime.definition.id}, table=${tableName}`);

        return true;
      }
    }

    return false;
  }

  private storeRuntimeDefinition(provider: VaultQueryTableProvider, source: string, parsed: ParsedProviderDefinition): RuntimeRefreshDefinition {
    const { context } = parsed;
    const runtime = this.createRuntimeDefinition(provider, source, parsed);
    const key = this.runtimeDefinitionKey(provider.id, context.path, context.blockIndex, context.blockHash);

    this.removeRuntimeDefinitionForBlock(provider.id, context.path, context.blockIndex, key);
    this.definitions.set(key, runtime);

    return runtime;
  }

  private removeRuntimeDefinitionForBlock(providerId: string, path: string, blockIndex: number, exceptKey: string): void {
    for (const [key, definition] of this.definitions.entries()) {
      if (
        key !== exceptKey &&
        definition.providerId === providerId &&
        definition.sourcePath === path &&
        definition.blockIndex === blockIndex
      ) {
        this.definitions.delete(key);
      }
    }
  }

  private createRuntimeDefinition(provider: VaultQueryTableProvider, source: string, { context, definition, parameters, storageKey }: ParsedProviderDefinition): RuntimeRefreshDefinition {
    assertLoadMode(definition.loadMode);

    if (!definition.id?.trim()) {
      throw new Error('Provider refresh definition must include an id.');
    }

    return {
      providerId: provider.id,
      providerDisplayName: provider.displayName,
      language: provider.definitionBlock.language,
      sourcePath: context.path,
      blockIndex: context.blockIndex,
      blockHash: context.blockHash || hashString(source),
      parameters,
      storageKey,
      definition,
    };
  }

  private renderRuntimeDefinition(container: HTMLElement, runtime: RuntimeRefreshDefinition): void {
    const refresh = () => this.refreshRuntimeDefinition(container, runtime);

    if (this.isDuplicateRuntimeDefinition(runtime)) {
      renderProviderError(
        container,
        'Duplicate definition',
        `Another ${runtime.providerDisplayName} definition uses id "${runtime.definition.id}". Resolve the duplicate before refreshing.`,
        refresh
      );

      return;
    }

    const statuses = this.getStatus(runtime.providerId)
      .filter(status => status.definitionId === runtime.definition.id);

    if (runtime.error && !statuses.some(status => status.lastError)) {
      renderProviderError(container, 'Definition error', runtime.error, refresh);

      return;
    }

    const provider = this.providers.get(runtime.providerId);
    const lazy = provider && this.isLazy(provider, runtime.definition);
    const rows = new Map<string, TableProviderStatus | undefined>(statuses.map(status => [status.tableName, status]));

    if (provider) {
      for (const name of this.definitionTableNames(provider, runtime)) {
        if (!rows.has(name)) rows.set(name, undefined);
      }
    }

    const storage = runtime.storageKey;
    const storageColumns = storage ? ['Storage', 'Storage name', 'Database size'] : [];
    const addRow = renderProviderDefinition(container, {
      title: runtime.providerDisplayName,
      subtitle: 'Provider definition indexed',
      metadata: { Definition: runtime.definition.id, Name: runtime.definition.displayName },
      columns: ['Table', 'Rows', ...storageColumns, 'As of', 'Expires At'],
      refresh,
    });
    const block = this.renderedBlocks.get(container);
    const badges = new Map<HTMLElement, TableProviderStatus | undefined>();

    if (block) block.badges = badges;

    for (const [name, status] of rows) {
      const asOf = status?.dataAsOf ?? status?.lastRefreshAt;
      const busy = status?.snapshotState === 'refreshing' || (!status && this.pendingLazyLoads.has(this.runtimeKey(runtime)));
      const badge = addRow([
        name, status ? String(status.rowCount) : EMPTY_STATUS_CELL,
        ...(storage ? [
          storage.memory ? 'Memory' : 'Disk', storage.group ?? EMPTY_STATUS_CELL,
          { text: databaseSize(status?.storageBytes), title: 'Total size for this provider definition, including indexes' },
        ] : []),
        asOf ? new Date(asOf).toLocaleString() : EMPTY_STATUS_CELL,
        status?.expiresAt ? new Date(status.expiresAt).toLocaleString() : EMPTY_STATUS_CELL,
      ], providerStatusLabel(status, Boolean(lazy), busy), !busy && Boolean(status?.lastError));

      badges.set(badge, status);
    }
  }

  private paintDatabaseBlock(container: HTMLElement, block: RenderedProviderBlock): void {
    const attached = this.attached;

    if (!attached?.enabled) {
      renderProviderBlockMessage(container, 'Other databases disabled', 'Enable Other databases in VaultQuery settings.');

      return;
    }

    const retry = () => this.rerenderProviderBlock(container, block);
    let definition: ReturnType<AttachedDatabases['describe']>;

    try {
      definition = attached.describe(block.source);
    } catch (error) {
      renderProviderError(container, 'SQLite definition error', error, retry);

      return;
    }

    const { config, status, schema } = definition;

    block.definitionId = sqliteIdentifierKey(config.id);

    const refresh = async () => {
      try {
        await attached.refresh(config.id);
      } catch (error) {
        if (this.renderedBlocks.get(container) !== block) return;
        container.empty();
        renderProviderError(container, 'SQLite refresh failed', error, refresh);
      }
    };

    if (status?.error) {
      renderProviderError(container, 'SQLite database error', status.error, refresh);

      return;
    }

    const ready = status?.state === 'ready';
    const addRow = renderProviderDefinition(container, {
      title: 'SQLite',
      subtitle: ready ? 'Database attached' : 'Database definition indexed',
      metadata: {
        Definition: config.id, Path: config.path,
        'Database size': status?.bytes ? databaseSize(status.bytes) : undefined,
        'As of': status?.lastRefreshAt ? new Date(status.lastRefreshAt).toLocaleString() : undefined,
      },
      columns: ['Table', 'Type'],
      refresh,
    });

    if (schema.length) {
      for (const item of schema) addRow([item.name, item.type === 'view' ? 'View' : 'Table'], ready ? 'Ready' : 'Refreshing');
    } else {
      const pending = status?.state === 'loading' ? 'Loading' : config.loadMode === 'lazy' ? 'Deferred' : 'Pending';

      addRow([ready ? 'No tables or views' : EMPTY_STATUS_CELL, EMPTY_STATUS_CELL], ready ? 'Ready' : pending);
    }
  }

  private async refreshRuntimeDefinition(container: HTMLElement, runtime: RuntimeRefreshDefinition): Promise<void> {
    this.recomputeDuplicateDefinitions();

    if (this.isDuplicateRuntimeDefinition(runtime)) {
      container.empty();
      this.renderRuntimeDefinition(container, runtime);

      return;
    }

    try {
      await this.refreshDefinition(runtime.providerId, runtime.definition.id, true);
    } catch (error) {
      runtime.error = getErrorMessage(error);
      container.empty();
      this.renderRuntimeDefinition(container, runtime);

      throw error;
    }
  }

  private isDuplicateRuntimeDefinition(runtime: RuntimeRefreshDefinition): boolean {
    return this.duplicateDefinitionKeys.has(this.definitionDuplicateKey(runtime.providerId, runtime.definition.id));
  }

  private recomputeDuplicateDefinitions(): void {
    const counts = new Map<string, number>();

    for (const definition of this.definitions.values()) {
      const key = this.definitionDuplicateKey(definition.providerId, definition.definition.id);

      counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    this.reconcileSharedStorage();
    this.duplicateDefinitionKeys = new Set(
      Array.from(counts.entries())
        .filter(([, count]) => count > 1)
        .map(([key]) => key)
    );

    this.updateSnapshotDefinitions();
  }

  private pruneRefreshBackoff(): void {
    const live = new Set(Array.from(this.definitions.values()).filter(runtime => this.providers.has(runtime.providerId))
      .map(runtime => this.definitionDuplicateKey(runtime.providerId, runtime.definition.id)));

    for (const [key, backoff] of this.refreshBackoff) {
      if (!live.has(this.definitionDuplicateKey(backoff.providerId, backoff.definitionId))) this.refreshBackoff.delete(key);
    }
  }

  private updateSnapshotDefinitions(): void {
    this.snapshots.setRegisteredProviders(this.activeProviders().filter(provider => provider.definitionTables).map(provider => provider.id));

    this.snapshots.setDefinitions(Array.from(this.definitions.values()).filter(runtime =>
      this.isProviderEnabled(runtime.providerId) && this.providers.get(runtime.providerId)?.definitionTables && !runtime.parseError));
  }

  public async prepareLazyTablesForRead(names: readonly string[]): Promise<boolean> {
    if (!this.enabled) return false;
    let waited = false;

    for (const [creation, tables] of this.pendingTables) {
      if (names.some(name => tables.has(sqliteIdentifierKey(name)))) {
        await creation;
        waited = true;
      }
    }

    if (!names.some(name => this.hasRegisteredTable(name))) return waited;
    const referenced = new Set(names.map(sqliteIdentifierKey));

    if (this.sharedKeys.size || this.conflicts.size) {
      for (const provider of this.activeProviders()) {
        if (provider.tables.some(table => referenced.has(sqliteIdentifierKey(table.name)))) await this.restoreShared(provider);
      }
    }

    for (const [key, initial] of Array.from(this.definitions)) {
      let runtime = initial;
      const provider = this.providers.get(runtime.providerId);

      if (!provider || !this.isProviderEnabled(provider.id) || !this.definitions.has(key) || runtime.parseError
        || !this.isLazy(provider, runtime.definition)) continue;
      const matches = this.definitionTableNames(provider, runtime).filter(table => referenced.has(sqliteIdentifierKey(table)));

      if (!matches.length) continue;
      if (this.isDuplicateRuntimeDefinition(runtime)) throw new Error(`Duplicate refresh definition id: ${runtime.definition.id}`);

      while (runtime.parameters && runtime.parameters.values !== this.noteBindings(runtime.sourcePath)) {
        const parsed = await this.parseDefinition(provider, runtime.parameters.source, {
          path: runtime.sourcePath, blockIndex: runtime.blockIndex, blockHash: runtime.blockHash,
        });

        const current = this.definitions.get(key);

        if (!current) throw new Error('Provider definition removed while resolving parameters.');

        if (current !== runtime) {
          runtime = current;
          continue;
        }

        runtime = this.storeRuntimeDefinition(provider, runtime.parameters.source, parsed);
        this.recomputeDuplicateDefinitions();
      }

      if (provider.definitionTables && matches.every(table => this.snapshots.ready(table))) continue;

      const pending = this.pendingLazyLoads.get(key);

      if (pending || this.shouldRefreshRuntimeDefinition(provider, runtime, Date.now())) {
        waited = true;

        const load = pending ?? this.refreshDefinition(provider.id, runtime.definition.id);

        if (provider.definitionTables) await this.snapshots.waitForSnapshot(matches[0], load);
        else await load;
      } else if (!provider.definitionTables) {
        for (const table of matches) {
          const status = this.tableStatus.get(this.statusKey(provider.id, runtime.definition.id, table));

          if (status?.lastError) throw new Error(status.lastError);
        }
      }
    }

    return waited;
  }

  public refreshStaleSnapshots(names: readonly string[], trigger: 'read' | 'index'): void {
    if (this.refreshDeferred || !this.enabled) return;

    for (const runtime of this.snapshots.staleReaders(names)) {
      const provider = this.providers.get(runtime.providerId);

      if (!provider || (trigger === 'index' && this.isLazy(provider, runtime.definition))) continue;
      void this.refreshDefinition(runtime.providerId, runtime.definition.id)
        .catch(error => logger.debug('Background provider snapshot refresh failed', refreshErrorDetails(runtime, error)));
    }
  }

  private removeRuntimeDefinitionsForPath(path: string): void {
    for (const [key, definition] of this.definitions.entries()) {
      if (definition.sourcePath === path) {
        this.definitions.delete(key);
      }
    }
  }

  private removeRenderedProviderBlocksForPath(path: string): void {
    for (const [container, block] of this.renderedBlocks.entries()) {
      if (block.sourcePath === path) {
        this.renderedBlocks.delete(container);
      }
    }
  }

  private extractFencedCodeBlocks(path: string, content: string): IndexedProviderDefinitionBlock[] {
    return scanMarkdownCodeFences(content)
      .map(block => ({
        path,
        language: block.language,
        source: block.source,
        blockIndex: block.blockIndex,
        blockHash: hashString(block.source),
      }));
  }

  private findBlockIndex(path: string, language: string, blockHash: string): number | null {
    const blocks = this.indexedBlocksByPath.get(path) ?? [];
    const block = blocks.find(candidate => candidate.language === language && candidate.blockHash === blockHash);

    if (block) {
      return block.blockIndex;
    }

    const languageBlocks = blocks.filter(candidate => candidate.language === language);

    return languageBlocks.length === 1 ? languageBlocks[0].blockIndex : null;
  }

  private findCurrentIndexedBlock(block: RenderedProviderBlock): IndexedProviderDefinitionBlock | undefined {
    const blocks = this.indexedBlocksByPath.get(block.sourcePath) ?? [];

    const matchingBlock = blocks.find(candidate => candidate.language === block.language &&
      candidate.blockIndex === this.findBlockIndex(block.sourcePath, block.language, hashString(block.source))
    );

    if (matchingBlock) {
      return matchingBlock;
    }

    const languageBlocks = blocks.filter(candidate => candidate.language === block.language);

    return languageBlocks.length === 1 ? languageBlocks[0] : undefined;
  }

  private updateStatus(provider: VaultQueryTableProvider, definitionId: string | undefined, table: ProviderTableDefinition, updates: Partial<RuntimeTableStatus>): void {
    const key = this.statusKey(provider.id, definitionId, table.name);
    const existing = this.tableStatus.get(key);

    const status: RuntimeTableStatus = {
      providerId: provider.id,
      displayName: provider.displayName,
      tableName: table.name,
      definitionId,
      rowCount: 0,
      active: true,
      ...existing,
      ...updates,
    };

    this.tableStatus.set(key, status);
  }

  private columnSql(column: ProviderColumnDefinition): string {
    return `${quoteValidatedIdentifier(column.name)} ${column.type}${column.nullable === false ? ' NOT NULL' : ''}`;
  }

  private validateProvider(provider: VaultQueryTableProvider): void {
    assertLoadMode(provider.loadMode);
    if (!provider.id.trim()) throw new Error('Provider id is required.');
    if (!provider.displayName.trim()) throw new Error('Provider displayName is required.');
    if (!provider.tables.length && !provider.definitionTables) throw new Error(`Provider ${provider.id} must declare at least one table.`);
    const snapshotFormat = provider.definitionTables?.format;

    if (provider.definitionTables && ((snapshotFormat !== 'csv' && snapshotFormat !== 'json') || provider.tables.length > 0)) {
      throw new Error('Definition snapshot providers require CSV or JSON snapshots and an empty static tables list.');
    }

    if (!provider.definitionBlock.language.trim()) throw new Error(`Provider ${provider.id} must declare a definition block language.`);
  }

  private validateTable(table: ProviderTableDefinition): void {
    validateSqlIdentifier(table.name, 'table name');
    if (!table.columns.length) throw new Error(`Third-party provider table ${table.name} must declare columns.`);

    for (const column of table.columns) {
      validateSqlIdentifier(column.name, 'column name');
    }

    for (const pk of table.primaryKey) {
      this.ensureTableColumn(table, pk);
    }
  }

  private ensureTableColumn(table: ProviderTableDefinition, columnName: string): void {
    if (!table.columns.some(column => column.name === columnName)) {
      throw new Error(`Column ${columnName} is not declared on third-party provider table ${table.name}.`);
    }
  }

  private toSqlParam(value: ProviderRowValue | undefined): SqlParam {
    if (value === undefined || value === null) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;

    return value;
  }

  private statusKey(providerId: string, definitionId: string | undefined, tableName: string): string {
    return `${providerId}:${definitionId ?? '*'}:${tableName}`;
  }

  private runtimeDefinitionKey(providerId: string, path: string, blockIndex: number, blockHash: string): string {
    return `${providerId}:${path}:${blockIndex}:${blockHash}`;
  }

  private runtimeKey(runtime: RuntimeRefreshDefinition): string {
    return this.runtimeDefinitionKey(runtime.providerId, runtime.sourcePath, runtime.blockIndex, runtime.blockHash);
  }

  private definitionDuplicateKey(providerId: string, definitionId: string): string {
    return `${providerId}:${definitionId}`;
  }

  private formatDuration(ms: number): string {
    if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
    if (ms % 60_000 === 0) return `${ms / 60_000}m`;

    return `${ms}ms`;
  }
}
