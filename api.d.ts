import { TFile, Component, EventRef } from 'obsidian';
export { EventRef } from 'obsidian';

type QueryValue = string | number | boolean | null | Uint8Array;
type SqlParameter = number | string | Uint8Array | null;

interface AttachedDatabaseOptions {
    id: string;
    path: string;
    loadMode?: 'lazy' | 'eager';
    refresh?: 'watch' | 'interval' | 'manual';
    refreshMinutes?: number;
}
interface AttachedDatabaseSchema {
    name: string;
    type: 'table' | 'view';
    columns: {
        name: string;
        type: string;
    }[];
    indexes: {
        name: string;
        unique: boolean;
        columns: string[];
    }[];
}
interface AttachedDatabaseStatus extends Required<AttachedDatabaseOptions> {
    state: 'pending' | 'loading' | 'ready' | 'error';
    sourcePath?: string;
    bytes?: number;
    tableCount?: number;
    lastRefreshAt?: number;
    error?: string;
}
interface AttachedDatabaseRegistration {
    refresh(): Promise<void>;
    unregister(): void;
}
interface AttachedDatabaseChange {
    id: string;
    tables: string[];
}

interface TemplateSubstitution {
    readonly value: unknown;
    readonly text: string;
    readonly directHelper?: string;
}
type TemplateRenderer = (strings: readonly string[], substitutions: readonly TemplateSubstitution[]) => string;

type ResolveNoteText = (text: string, format?: (value: string) => string, render?: TemplateRenderer) => Promise<string>;

interface CsvFormat {
    readonly kind: 'csv';
    readonly bom: boolean;
    readonly newline: '\n' | '\r\n';
    readonly terminalNewline: boolean;
}
interface JsonArrayView {
    readonly steps: string[][];
    readonly wrapper?: boolean;
    readonly suffix?: number;
    readonly fields: string[];
}
interface JsonFormat {
    readonly arrays?: JsonArrayView[];
    readonly single?: boolean;
    readonly kind: 'json';
    readonly bom: boolean;
    readonly indent: string;
    readonly newline: '\n' | '\r\n';
    readonly terminalNewline: boolean;
    readonly root: string | null;
    readonly scalarRows: boolean;
    readonly unsafeIntegers: boolean;
}
type TabularFormat = CsvFormat | JsonFormat;
type DataFileFormat = TabularFormat['kind'];
declare const TABULAR_COLUMN_TYPES: readonly ["TEXT", "INTEGER", "REAL", "BOOLEAN", "JSON"];
type TabularColumnType = typeof TABULAR_COLUMN_TYPES[number];
interface TabularColumn {
    readonly name: string;
    readonly type: TabularColumnType;
}
type TabularValue = string | number | null;
type TabularRows = readonly (readonly TabularValue[])[];
interface TabularDocument<Format extends TabularFormat = TabularFormat> {
    readonly path: string;
    readonly columns: readonly TabularColumn[];
    readonly rows: TabularRows;
    readonly format: Format;
    readonly source: string;
    readonly sourceBytes: number;
    readonly wrapper?: string;
}
interface TabularParseLimits {
    readonly maxFileBytes: number;
    readonly maxColumns: number;
}

interface ParameterRange {
    min: number;
    max: number;
}
type ParameterValue = number | string | boolean | string[] | ParameterRange;
type ParameterScale = 'linear' | 'log';
interface ParameterDefinition {
    readonly name: string;
    readonly type: string;
    readonly control: string;
    readonly label: string;
    readonly defaultValue: ParameterValue;
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    readonly scale?: ParameterScale;
    readonly showValue?: boolean;
    readonly width?: string;
    readonly options?: readonly string[];
    readonly rows?: readonly Readonly<Record<string, unknown>>[];
    readonly optionsQuery?: string;
    readonly defaultAll?: boolean;
    readonly defaultFromOptions?: boolean;
    readonly extra: Readonly<Record<string, unknown>>;
}

type ProviderColumnType = 'TEXT' | 'INTEGER' | 'REAL' | 'BLOB';
interface ProviderColumnDefinition {
    name: string;
    type: ProviderColumnType;
    nullable?: boolean;
    description?: string;
}
interface ProviderIndexDefinition {
    name: string;
    columns: string[];
    unique?: boolean;
    noCase?: boolean;
}
interface ProviderForeignKeyDefinition {
    columns: string[];
    references: {
        table: string;
        columns: string[];
    };
}
interface ProviderTableDefinition {
    name: string;
    description?: string;
    columns: ProviderColumnDefinition[];
    primaryKey: string[];
    indexes?: ProviderIndexDefinition[];
    foreignKeys?: ProviderForeignKeyDefinition[];
    retiredIndexes?: ProviderIndexDefinition[];
    defaultStaleAfterMs?: number;
}
type ProviderLoadMode = 'eager' | 'lazy';
interface ProviderRefreshDefinition<Request = Record<string, unknown>> {
    id: string;
    displayName?: string;
    loadMode?: ProviderLoadMode;
    requestedTables?: string[];
    request: Request;
}
interface ProviderDefinitionBlockContext {
    resolveNoteText?: ResolveNoteText;
    path: string;
    blockIndex: number;
    blockHash: string;
}
interface ProviderDefinitionBlock<Request = Record<string, unknown>> {
    noteParameters?: boolean;
    language: string;
    parse: (source: string, context: ProviderDefinitionBlockContext) => Promise<ProviderRefreshDefinition<Request>> | ProviderRefreshDefinition<Request>;
    completions?: ProviderDefinitionCompletionConfig;
}
interface ProviderDefinitionCompletionItem {
    label: string;
    apply?: string;
    detail?: string;
    type?: string;
}
interface ProviderDefinitionCompletionConfig {
    keys: ProviderDefinitionCompletionItem[];
    values?: Record<string, ProviderDefinitionCompletionItem[]>;
    multiValueKeys?: string[];
    nestedKeys?: Record<string, ProviderDefinitionCompletionItem[]>;
}
interface ProviderRefreshContext<Request = Record<string, unknown>> {
    providerId: string;
    definitionId: string;
    requestedTables?: string[];
    request: Request;
    existingStatus: TableProviderStatus[];
    existingSnapshots?: ProviderExistingSnapshot[];
    forceRefresh?: boolean;
    signal?: AbortSignal;
}
interface ProviderSnapshotMetadata {
    table: string;
    revision: string;
    asOf: number;
    validatedAt?: number;
    expiresAt: number;
    etag?: string;
    lastModified?: string;
}
interface ProviderExistingSnapshot extends ProviderSnapshotMetadata {
    columns?: readonly TabularColumn[];
}
interface ProviderTableSnapshot extends ProviderSnapshotMetadata {
    indexes?: ProviderIndexDefinition[];
    foreignKeys?: ProviderForeignKeyDefinition[];
    maxSnapshotBytes?: number | null;
    kind: 'table';
    document: TabularDocument;
}
type ProviderRowValue = string | number | boolean | null;
interface ProviderTableRows {
    replaceWhere?: Record<string, ProviderRowValue>;
    rows: Record<string, ProviderRowValue>[];
    asOf?: number;
    expiresAt?: number;
}
interface ProviderRefreshResult {
    tables: Record<string, ProviderTableRows>;
    snapshots?: ProviderTableSnapshot[];
    unchangedSnapshots?: ProviderSnapshotMetadata[];
}
interface ProviderTablesChangedEvent {
    providerId: string;
    definitionId: string;
    tables: string[];
}
interface VaultQueryTableProvider<Request = Record<string, unknown>> {
    id: string;
    displayName: string;
    loadMode?: ProviderLoadMode;
    tables: ProviderTableDefinition[];
    definitionTables?: {
        format: 'csv' | 'json';
    };
    definitionBlock: ProviderDefinitionBlock<Request>;
    refresh(context: ProviderRefreshContext<Request>): Promise<ProviderRefreshResult>;
    whenIdle?: () => Promise<void>;
}
interface TableProviderRegistration {
    providerId: string;
    tables: Array<{
        name: string;
    }>;
}
interface TableProviderStatus {
    storage?: 'disk' | 'memory';
    storageName?: string;
    storageBytes?: number;
    providerId: string;
    displayName: string;
    tableName: string;
    rowCount: number;
    definitionId?: string;
    dataAsOf?: number;
    lastRefreshAt?: number;
    expiresAt?: number;
    lastError?: string;
    active: boolean;
    lastValidatedAt?: number;
    snapshotRevision?: string;
    snapshotState?: 'pending' | 'ready' | 'stale' | 'refreshing' | 'unavailable';
    schemaChanged?: boolean;
}
interface IndexedProviderDefinitionBlock {
    path: string;
    language: string;
    source: string;
    blockIndex: number;
    blockHash: string;
}

type Row = Record<string, unknown>;
type SqlAndParams = {
    sql: string;
    params?: SqlParameter[];
};
type PreviewResult = {
    op: "insert" | "update" | "delete" | "multi";
    table: string;
    pkCols: string[];
    ids: unknown[][];
    rowids?: number[];
    before: Row[];
    after: Row[];
    sqlToApply: SqlAndParams[];
    multiResults?: PreviewResult[];
    planId?: string;
    dataFileColumns?: readonly string[];
};

declare const DATA_FILE_STATUSES: readonly ["ready", "unvalidated", "unavailable"];
interface IndexedDataFile {
    readonly path: string;
    readonly relationName: string | null;
    readonly columns: readonly TabularColumn[];
    readonly revision: string;
    readonly mtime: number;
    readonly sourceBytes: number;
    readonly format: TabularFormat | null;
    readonly status: typeof DATA_FILE_STATUSES[number];
    readonly error: string | null;
}

type ExternalRefreshMode = 'watch' | 'interval' | 'manual';
interface ExternalRoot {
    path: string;
    extensions: string[];
    refresh?: ExternalRefreshMode;
    refreshMinutes?: number;
}
type ExternalRootState = 'ready' | 'missing' | 'unreadable' | 'inside-vault' | 'unsupported-platform' | 'invalid';
interface ResolvedExternalRoot extends ExternalRoot {
    refresh: ExternalRefreshMode;
    refreshMinutes: number;
    state: ExternalRootState;
    error: string | null;
}
declare function retainsRows(state: ExternalRootState): boolean;

type NoteSource = string | TFile;

interface IndexingProgress {
  current: number;
  total: number;
  currentFile: string;
}

interface IndexingStatus {
  isIndexing: boolean;
  progress?: IndexingProgress;
}

interface IndexingStats {
  timestamp: number;
  totalFiles: number;
  totalTime: number;
  avgTimePerFile: number;
  filesPerSecond: number;
  slowFiles: Array<{
    path: string;
    size: number;
    processingTime: number;
    details: string;
  }>;
}

interface SnapshotTimings {
    templateMs?: number;
    prepareMs?: number;
    mirrorSyncMs?: number;
    providerReadyMs?: number;
    databaseMs?: number;
    workerQueueMs?: number;
    workerSqlMs?: number;
}
interface QueryIterationOptions {
    signal?: AbortSignal;
    snapshot?: boolean;
    snapshotTimings?: SnapshotTimings;
    onSnapshotRead?: () => void;
}
declare class QueryIterationInvalidatedError extends Error {
    constructor();
}

type SqlHighlightKind = 'comment' | 'string' | 'number' | 'keyword' | 'function' | 'type' | 'name' | 'operator';
interface SqlHighlightToken {
    readonly from: number;
    readonly to: number;
    readonly kind: SqlHighlightKind;
}

interface SqlCompletionRequest {
    sql: string;
    cursor: number;
    explicit?: boolean;
    scope?: 'query' | 'trigger';
}
interface SqlCompletionItem {
    label: string;
    displayLabel?: string;
    apply: string;
    detail?: string;
    type?: string;
    boost?: number;
    cursorOffset?: number;
}
interface SqlCompletionResult {
    from: number;
    to: number;
    items: SqlCompletionItem[];
}

interface ParameterDraft {
    readonly name: string;
    readonly type: string;
    readonly control: string;
}
interface ParameterControlContext {
    readonly definition: ParameterDefinition;
    readonly key: string;
    getValue(): ParameterValue;
    report(raw: unknown, options?: {
        continuous?: boolean;
    }): void;
    register(cleanup: () => void): void;
}
type ParameterDisplay = (value: ParameterValue) => void;
interface ParameterTypeExtension {
    readonly type: string;
    readonly controls?: readonly string[];
    defaultControl(draft: {
        min?: number;
        max?: number;
        hasOptions: boolean;
    }): string;
    coerce(raw: unknown, definition: ParameterDefinition): ParameterValue | undefined;
    emptyValue(definition: ParameterDefinition): ParameterValue;
}
interface ParameterControlExtension {
    readonly control: string;
    readonly types?: readonly string[];
    readonly freeEntry?: boolean;
    coerce?(raw: unknown, definition: ParameterDefinition): ParameterValue | undefined;
    validate?(definition: ParameterDefinition, hasOptionsQuery: boolean): string | undefined;
    render(item: HTMLElement, context: ParameterControlContext): ParameterDisplay;
}
interface ParameterKeyInfo {
    readonly key: string;
    readonly description?: string;
    readonly apply?: string;
    readonly choices?: readonly string[];
    readonly choiceDetails?: Readonly<Record<string, string>>;
    readonly examples?: readonly string[];
}
interface ParameterKeyExtension {
    readonly key: string;
    readonly description?: string;
    readonly apply?: string;
    readonly choices?: readonly string[];
    readonly choiceDetails?: Readonly<Record<string, string>>;
    readonly examples?: readonly string[];
    parse(raw: unknown, draft: ParameterDraft): {
        value: unknown;
    } | {
        error: string;
    };
    decorate?(item: HTMLElement, context: ParameterControlContext): void;
}
interface ParameterChange {
    readonly names: ReadonlySet<string>;
    readonly continuous: boolean;
    readonly origin?: object;
    readonly definitions: boolean;
}
interface ParameterSetOptions {
    continuous?: boolean;
    origin?: object;
}
interface ParameterControlsOptions {
    includeNote?: boolean;
    layout?: 'horizontal' | 'vertical';
    collapsed?: boolean;
}
interface RenderedParameterControls {
    dispose(): void;
}
interface ParameterScope {
    readonly definitions: readonly ParameterDefinition[];
    readonly errors: readonly string[];
    values(names?: Iterable<string>): Record<string, ParameterValue>;
    set(changes: Record<string, unknown>, options?: ParameterSetOptions): void;
    publish(values: Record<string, unknown>, options?: {
        origin?: object;
    }): void;
    provideBindings(root: string, values: Record<string, unknown>): void;
    refreshOptions?(queries: ReadonlySet<string>, origin?: object): Promise<void>;
    onChange(listener: (change: ParameterChange) => void, options?: {
        delayMs?: number;
    }): () => void;
    renderControls(host: HTMLElement, options?: ParameterControlsOptions): RenderedParameterControls;
}
interface ParameterScopeRequest {
    sourcePath: string;
    owner: Component;
    declarations?: unknown;
    noteScoped?: boolean;
    order?: number;
    bindings?: Record<string, Record<string, unknown>>;
}
interface VaultQueryParameterAPI {
    registerType(extension: ParameterTypeExtension): () => void;
    registerControl(extension: ParameterControlExtension): () => void;
    registerKey(extension: ParameterKeyExtension): () => void;
    keys(): ParameterKeyInfo[];
    openScope(request: ParameterScopeRequest): Promise<ParameterScope>;
}

interface WatchQueryOptions {
    sourcePath?: string;
    onResults(rows: QueryResult[], signal: AbortSignal): void | Promise<void>;
    onError(error: unknown): void;
}
interface QuerySubscription {
    refresh(): void;
    pause(): void;
    resume(): void;
    dispose(): void;
}

interface SchemaColumnDoc {
    name: string;
    type: string;
    description: string;
    defaultVal?: string;
}
interface SchemaTable {
    name: string;
    description?: string;
    isView: boolean;
    columns: SchemaColumnDoc[];
    notes: string[];
    section?: string;
    sectionNote?: string;
    details?: string[];
}

interface AutocompleteSchemaRelationInfo {
    database?: string;
    name: string;
    type: 'table' | 'view';
    description?: string;
}
interface AutocompleteSchemaColumnInfo {
    database?: string;
    relation: string;
    name: string;
    type: string;
    description?: string;
    write?: 'insert' | 'insert-update' | 'read-only';
}
interface AutocompleteSchemaShape {
    relations: AutocompleteSchemaRelationInfo[];
    columns: AutocompleteSchemaColumnInfo[];
    functions: string[];
}

interface ExternalRootFailure {
    path: string;
    reason: string;
}
interface ExternalRootScanStatus extends ResolvedExternalRoot {
    scanning: boolean;
    filesFound: number;
    lastScanStarted: number | null;
    lastScanCompleted: number | null;
    failures: ExternalRootFailure[];
}
interface ExternalRootStatus extends ExternalRootScanStatus {
    filesIndexed: number;
    filesSkipped: number;
}

interface FileIndexedEvent {
    path: string;
    isUpdate: boolean;
    source: FileIndexedSource;
    tables?: string[];
}
type FileIndexedSource = 'note' | 'other-file' | 'image' | 'csv';
interface FilesIndexedEvent {
    paths: string[];
    isUpdate: boolean;
    source: FileIndexedSource;
    tables?: string[];
}
interface ExternalRootsChangedEvent {
    roots: ExternalRootStatus[];
}
interface QueryRelations {
    relations: string[];
    complete: boolean;
}
interface FileRemovedEvent {
    path: string;
}
interface VaultIndexedEvent {
    filesIndexed: number;
    filesRemoved: number;
    isForced: boolean;
}
interface DatabaseLostEvent {
    error: string;
    timestamp: number;
}
interface DatabaseRestoredEvent {
    timestamp: number;
}
interface DatabaseHealth {
    healthy: boolean;
    error?: string;
    diagnostics: Record<string, unknown>;
}
interface QueryResult {
    [key: string]: QueryValue;
}
interface VaultQueryCapabilities {
    writeEnabled: boolean;
    fileDeleteEnabled: boolean;
    thirdPartyProviderTablesEnabled: boolean;
    sources: {
        otherFiles: boolean;
        images: boolean;
        externalRoots: boolean;
        csv: boolean;
        remoteData: boolean;
        providerTables: boolean;
    };
    indexing: {
        content: boolean;
        frontmatter: boolean;
        tables: boolean;
        tasks: boolean;
        headings: boolean;
        links: boolean;
        unresolvedLinks: boolean;
        embeds: boolean;
        tags: boolean;
        blocks: boolean;
        listItems: boolean;
    };
}
interface QueryMirrorStatus {
    active: boolean;
    reason?: string;
}
interface QueryTemplateOptions {
    bindings?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    scope?: ParameterScope;
}
interface IVaultQueryAPI {
    readonly parameters: VaultQueryParameterAPI;
    iterateQueryBatches(sql: string, noteSource?: NoteSource, options?: QueryIterationOptions & QueryTemplateOptions): AsyncIterableIterator<QueryResult[]>;
    /**
     * Run a single SELECT against the indexed vault data, excluding action functions.
     * Pass a note when the query uses `{this.*}` placeholders.
     */
    query(sql: string, noteSource?: NoteSource, options?: QueryTemplateOptions): Promise<QueryResult[]>;
    /**
     * Reindex files that have changed since the last run.
     */
    reindexVault(): Promise<void>;
    forceReindexVault(): Promise<void>;
    /**
     * Reindex one note by vault-relative path.
     */
    reindexNote(notePath: string): Promise<void>;
    /**
     * Process any pending actions queued by vq_* SQL functions.
     */
    processPendingTriggerActions(): Promise<void>;
    /**
     * Current indexing state and progress, if indexing is running.
     */
    getIndexingStatus(): IndexingStatus;
    /**
     * Wait until indexing is idle. The canonical way to wait for the index.
     * Useful before a plugin runs queries that need the full vault, not a
     * partially built startup index. Rejects if timeoutMs expires before it is ready.
     */
    waitForIndexing(timeoutMs?: number, signal?: AbortSignal): Promise<void>;
    /**
     * Check whether the database is currently usable.
     */
    checkDatabaseHealthAsync(): Promise<DatabaseHealth>;
    /**
     * Remove one file from the index without deleting it.
     */
    deindex(path: string): Promise<void>;
    /**
     * Indexed files and the modification time recorded for each one.
     */
    getIndexedFiles(): Promise<Array<{
        path: string;
        modified: number;
    }>>;
    /**
     * True when the file is missing from the index or its mtime has changed.
     */
    needsIndexing(file: TFile): Promise<boolean>;
    /**
     * Index one note. Provide content if you already have it.
     */
    indexNote(file: TFile, content?: string): Promise<void>;
    /**
     * Markdown schema reference used by the schema code block.
     */
    getSchemaInfo(): Promise<string>;
    getSchemaTables(): Promise<SchemaTable[]>;
    /**
     * Live schema data for editor autocomplete.
     */
    getAutocompleteSchema(): Promise<AutocompleteSchemaShape>;
    getSqlCompletions(request: SqlCompletionRequest): Promise<SqlCompletionResult | null>;
    highlightSql(sql: string): SqlHighlightToken[];
    /**
     * True when a file passes the indexing filters in settings.
     */
    shouldIndexFile(file: TFile): boolean;
    getDataFileSources(): readonly IndexedDataFile[];
    invalidateDataFile(path: string, waitForPending?: () => Promise<void>): void;
    invalidateProviderDefinitions(path: string): void;
    renameProviderDefinitions(previousPath: string, currentPath: string): string[];
    discardPreview(id: string): void;
    getDataFileColumnNames(results: readonly Record<string, unknown>[]): Promise<readonly string[] | undefined>;
    /**
     * Timing details from the last indexing run.
     */
    getPerformanceStats(): IndexingStats | null;
    /**
     * Recreate dynamic markdown-table views from `table_cells`.
     */
    rebuildTableViews(): Promise<void>;
    /**
     * Execute schema SQL or explicit action functions and await immediate queued actions.
     * File actions require write access and real-time indexing. For INSERT, UPDATE,
     * and DELETE changes to vault files, use `previewQuery()` and `applyPreview()`.
     */
    execute(sql: string, params?: unknown[], noteSource?: NoteSource): Promise<number>;
    /**
     * Enabled features and write permissions for the current settings.
     */
    getCapabilities(): VaultQueryCapabilities;
    getQueryMirrorStatus(): QueryMirrorStatus;
    /**
     * Register or replace a JavaScript-backed SQL function.
     */
    registerCustomFunction(name: string, source: string): Promise<void>;
    registerTableProvider(provider: VaultQueryTableProvider): Promise<TableProviderRegistration>;
    unregisterTableProvider(providerId: string): Promise<void>;
    getTableProviderStatus(providerId?: string): Promise<TableProviderStatus[]>;
    getQueryProviderStatus(sql: string): Promise<TableProviderStatus[]>;
    getProviderDefinitionCompletions(language: string): ProviderDefinitionCompletionConfig | null;
    registerDatabase(options: AttachedDatabaseOptions): Promise<AttachedDatabaseRegistration>;
    getDatabases(): AttachedDatabaseStatus[];
    getDatabaseSchema(id: string): Promise<AttachedDatabaseSchema[]>;
    getDatabaseStatus(id: string): AttachedDatabaseStatus | undefined;
    refreshDatabase(id: string): Promise<void>;
    clearProviderDiskStorage(): Promise<void>;
    getQueryRelations(sql: string): Promise<QueryRelations>;
    watchQuery(sql: string, options: WatchQueryOptions): QuerySubscription;
    /**
     * Preview an INSERT, UPDATE, or DELETE without committing it.
     */
    previewQuery(sql: string, params?: unknown[], noteSource?: NoteSource): Promise<PreviewResult>;
    /**
     * Commit a preview and sync the resulting edits to vault files.
     */
    applyPreview(previewResult: PreviewResult): Promise<string[]>;
    /**
     * Fired after one file has been indexed.
     */
    on(event: 'file-indexed', callback: (event: FileIndexedEvent) => void): EventRef;
    on(event: 'files-indexed', callback: (event: FilesIndexedEvent) => void): EventRef;
    on(event: 'index-sweep-complete', callback: (event: {
        table: string;
    }) => void): EventRef;
    /**
     * Fired after one file has been removed from the index.
     */
    on(event: 'file-removed', callback: (event: FileRemovedEvent) => void): EventRef;
    /**
     * Fired after a full or incremental vault reindex completes.
     */
    on(event: 'vault-indexed', callback: (event: VaultIndexedEvent) => void): EventRef;
    /**
     * Fired when VaultQuery detects a lost database connection.
     */
    on(event: 'database-lost', callback: (event: DatabaseLostEvent) => void): EventRef;
    /**
     * Fired after VaultQuery recreates the database and reindexes.
     */
    on(event: 'database-restored', callback: (event: DatabaseRestoredEvent) => void): EventRef;
    /**
     * Fired after a third-party provider table refresh has been materialized.
     */
    on(event: 'database-changed', callback: (event: AttachedDatabaseChange) => void): EventRef;
    on(event: 'provider-tables-changed', callback: (event: ProviderTablesChangedEvent) => void): EventRef;
    on(event: 'external-roots-changed', callback: (event: ExternalRootsChangedEvent) => void): EventRef;
    /**
     * Remove a listener returned from `on()`.
     */
    off(ref: EventRef): void;
}

declare const PROVIDER_WAIT_CEILING_MS = 30000;
declare function isProviderTableArriving(status: TableProviderStatus | undefined, waitedMs: number): boolean;
declare class ProviderSnapshotUnavailableError extends Error {
    readonly tableName?: string | undefined;
    providerWait?: {
        tableName: string;
        timeoutMs: number;
        status: TableProviderStatus;
    };
    constructor(message: string, tableName?: string | undefined);
}

/**
 * Helper functions for third-party plugins to access the VaultQuery API.
 */

declare const VAULTQUERY_API_READY_EVENT = "vaultquery:api-ready";
interface WaitForAPIOptions {
    timeoutMs?: number;
    /** If true, also waits for indexing to complete before returning (default: false) */
    waitForReady?: boolean;
}
interface VaultQueryProviderRegistrationLogger {
    debug?: (message: string) => void;
    info?: (message: string) => void;
    warn?: (message: string) => void;
    error?: (message: string, error?: unknown) => void;
}
interface RegisterVaultQueryTableProvidersOptions {
    /** Stable plugin id used in log messages */
    pluginId: string;
    /** Provider objects to register with VaultQuery */
    providers: VaultQueryTableProvider[];
    /** Optional logger; defaults to console */
    logger?: VaultQueryProviderRegistrationLogger;
}
interface ManagedVaultQueryTableProviderRegistration {
    dispose(): Promise<void>;
}
type VaultQueryAppLike = object & {
    plugins?: {
        enabledPlugins?: ReadonlySet<string>;
        plugins?: Record<string, {
            api?: IVaultQueryAPI;
            declareProviderDefinitionBlockLanguages?: (languages: readonly string[]) => void;
        }>;
    };
    workspace?: {
        on(name: string, callback: () => void): unknown;
        offref(ref: unknown): void;
    };
};
declare function declareVaultQueryProviderBlockLanguages(app: VaultQueryAppLike, languages: readonly string[]): void;
/**
 * Get the VaultQuery API if the plugin is loaded and enabled.
 * Returns null if VaultQuery is not installed or not yet initialized.
 *
 * @param app - An Obsidian-like app object with plugin registry access
 * @returns The VaultQuery API or null if not available
 *
 * @example
 * ```typescript
 * import { getVaultQueryAPI } from 'vaultquery/api';
 *
 * const api = getVaultQueryAPI(this.app);
 * if (api) {
 *   const results = await api.query('SELECT path FROM notes');
 * }
 * ```
 */
declare function getVaultQueryAPI(app: VaultQueryAppLike): IVaultQueryAPI | null;
/**
 * Whether the VaultQuery plugin is turned on in this vault. True while it is still
 * starting, when `getVaultQueryAPI()` returns null. Use it to tell "not installed"
 * from "not ready yet".
 *
 * @param app - An Obsidian-like app object with plugin registry access
 */
declare function isVaultQueryEnabled(app: VaultQueryAppLike): boolean;
/**
 * Wait for the VaultQuery API to become available.
 * Useful when a plugin loads before VaultQuery, especially on mobile.
 * Resolves to null at once when VaultQuery is not turned on, rather than after the timeout.
 *
 * @param app - An Obsidian-like app object with plugin registry access
 * @param options - How long to wait, and whether to wait for indexing too
 * @returns The VaultQuery API, or null if VaultQuery is not turned on or did not start in time
 *
 * @example
 * ```typescript
 * import { waitForVaultQueryAPI } from 'vaultquery/api';
 *
 * // In a plugin's onload():
 * const api = await waitForVaultQueryAPI(this.app);
 *
 * if (!api) {
 *   console.warn('VaultQuery not available');
 *   return;
 * }
 *
 * // API is ready
 * await api.waitForIndexing();
 * const results = await api.query('SELECT path FROM notes');
 * ```
 */
declare function waitForVaultQueryAPI(app: VaultQueryAppLike, options?: WaitForAPIOptions): Promise<IVaultQueryAPI | null>;
declare function registerVaultQueryTableProviders(app: VaultQueryAppLike, options: RegisterVaultQueryTableProvidersOptions): Promise<ManagedVaultQueryTableProviderRegistration>;

declare class FilePreviewStaleError extends Error {
    readonly code = "FILE_PREVIEW_STALE";
    constructor(message?: string);
}
type FileWritePhase = 'preflight' | 'write' | 'verify' | 'index' | 'save';
declare class FileWriteApplyError extends Error {
    readonly phase: FileWritePhase;
    readonly completedPaths: string[];
    readonly unknownPaths: string[];
    readonly untouchedPaths: string[];
    readonly failedPath?: string | undefined;
    readonly code = "FILE_WRITE_APPLY_FAILED";
    constructor(message: string, phase: FileWritePhase, completedPaths: string[], unknownPaths: string[], untouchedPaths: string[], failedPath?: string | undefined);
}

interface VaultQueryPlugin {
    api: IVaultQueryAPI;
}

export { FilePreviewStaleError, FileWriteApplyError, PROVIDER_WAIT_CEILING_MS, ProviderSnapshotUnavailableError, QueryIterationInvalidatedError, VAULTQUERY_API_READY_EVENT, declareVaultQueryProviderBlockLanguages, getVaultQueryAPI, isProviderTableArriving, isVaultQueryEnabled, registerVaultQueryTableProviders, retainsRows, waitForVaultQueryAPI };
export type { AttachedDatabaseChange, AttachedDatabaseOptions, AttachedDatabaseRegistration, AttachedDatabaseSchema, AttachedDatabaseStatus, AutocompleteSchemaColumnInfo, AutocompleteSchemaRelationInfo, AutocompleteSchemaShape, CsvFormat, DataFileFormat, DatabaseHealth, DatabaseLostEvent, DatabaseRestoredEvent, ExternalRoot, ExternalRootFailure, ExternalRootState, ExternalRootStatus, ExternalRootsChangedEvent, FileIndexedEvent, FileIndexedSource, FileRemovedEvent, FileWritePhase, FilesIndexedEvent, IVaultQueryAPI, IndexedProviderDefinitionBlock, IndexingStats, JsonFormat, ManagedVaultQueryTableProviderRegistration, NoteSource, ParameterChange, ParameterControlContext, ParameterControlExtension, ParameterControlsOptions, ParameterDefinition, ParameterDisplay, ParameterDraft, ParameterKeyExtension, ParameterKeyInfo, ParameterRange, ParameterScale, ParameterScope, ParameterScopeRequest, ParameterSetOptions, ParameterTypeExtension, ParameterValue, PreviewResult, ProviderColumnDefinition, ProviderColumnType, ProviderDefinitionBlock, ProviderDefinitionBlockContext, ProviderDefinitionCompletionConfig, ProviderDefinitionCompletionItem, ProviderExistingSnapshot, ProviderForeignKeyDefinition, ProviderIndexDefinition, ProviderLoadMode, ProviderRefreshContext, ProviderRefreshDefinition, ProviderRefreshResult, ProviderRowValue, ProviderSnapshotMetadata, ProviderTableDefinition, ProviderTableRows, ProviderTableSnapshot, ProviderTablesChangedEvent, QueryIterationOptions, QueryMirrorStatus, QueryRelations, QueryResult, QuerySubscription, QueryTemplateOptions, QueryValue, RegisterVaultQueryTableProvidersOptions, RenderedParameterControls, SchemaColumnDoc, SchemaTable, SqlCompletionItem, SqlCompletionRequest, SqlCompletionResult, SqlHighlightKind, SqlHighlightToken, TableProviderRegistration, TableProviderStatus, TabularColumn, TabularColumnType, TabularDocument, TabularFormat, TabularParseLimits, TabularValue, VaultIndexedEvent, VaultQueryAppLike, VaultQueryCapabilities, VaultQueryParameterAPI, VaultQueryPlugin, VaultQueryProviderRegistrationLogger, VaultQueryTableProvider, WaitForAPIOptions, WatchQueryOptions };
