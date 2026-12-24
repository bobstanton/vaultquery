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

export type { IndexedProviderDefinitionBlock, ParameterDefinition, ParameterRange, ParameterScale, ParameterValue, ProviderColumnDefinition, ProviderColumnType, ProviderDefinitionBlock, ProviderDefinitionBlockContext, ProviderDefinitionCompletionConfig, ProviderDefinitionCompletionItem, ProviderExistingSnapshot, ProviderForeignKeyDefinition, ProviderIndexDefinition, ProviderLoadMode, ProviderRefreshContext, ProviderRefreshDefinition, ProviderRefreshResult, ProviderRowValue, ProviderSnapshotMetadata, ProviderTableDefinition, ProviderTableRows, ProviderTableSnapshot, ProviderTablesChangedEvent, TableProviderRegistration, TableProviderStatus, VaultQueryTableProvider };
