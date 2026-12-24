import type { ResolveNoteText } from '../Services/NoteText';
import type { TabularColumn, TabularDocument } from '../Tabular/TabularTypes';

export type { ParameterDefinition, ParameterRange, ParameterScale, ParameterValue } from '../Parameters/ParameterDefinitionTypes';

export type ProviderColumnType = 'TEXT' | 'INTEGER' | 'REAL' | 'BLOB';

export interface ProviderColumnDefinition {
  name: string;
  type: ProviderColumnType;
  nullable?: boolean;
  description?: string;
}

export interface ProviderIndexDefinition {
  name: string;
  columns: string[];
  unique?: boolean;
  noCase?: boolean;
}

export interface ProviderForeignKeyDefinition {
  columns: string[];
  references: { table: string; columns: string[] };
}

export interface ProviderTableDefinition {
  name: string;
  description?: string;
  columns: ProviderColumnDefinition[];
  primaryKey: string[];
  indexes?: ProviderIndexDefinition[];
  foreignKeys?: ProviderForeignKeyDefinition[];
  retiredIndexes?: ProviderIndexDefinition[];
  defaultStaleAfterMs?: number;
}

export type ProviderLoadMode = 'eager' | 'lazy';

export interface ProviderRefreshDefinition<Request = Record<string, unknown>> {
  id: string;
  displayName?: string;
  loadMode?: ProviderLoadMode;
  requestedTables?: string[];
  request: Request;
}

export interface ProviderDefinitionBlockContext {
  resolveNoteText?: ResolveNoteText;
  path: string;
  blockIndex: number;
  blockHash: string;
}

export interface ProviderDefinitionBlock<Request = Record<string, unknown>> {
  noteParameters?: boolean;
  language: string;
  parse: (source: string, context: ProviderDefinitionBlockContext) => Promise<ProviderRefreshDefinition<Request>> | ProviderRefreshDefinition<Request>;
  completions?: ProviderDefinitionCompletionConfig;
}

export interface ProviderDefinitionCompletionItem {
  label: string;
  apply?: string;
  detail?: string;
  type?: string;
}

export interface ProviderDefinitionCompletionConfig {
  keys: ProviderDefinitionCompletionItem[];
  values?: Record<string, ProviderDefinitionCompletionItem[]>;
  multiValueKeys?: string[];
  nestedKeys?: Record<string, ProviderDefinitionCompletionItem[]>;
}

export interface ProviderRefreshContext<Request = Record<string, unknown>> {
  providerId: string;
  definitionId: string;
  requestedTables?: string[];
  request: Request;
  existingStatus: TableProviderStatus[];
  existingSnapshots?: ProviderExistingSnapshot[];
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export interface ProviderSnapshotMetadata {
  table: string;
  revision: string;
  asOf: number;
  validatedAt?: number;
  expiresAt: number;
  etag?: string;
  lastModified?: string;
}

export interface ProviderExistingSnapshot extends ProviderSnapshotMetadata {
  columns?: readonly TabularColumn[];
}

export interface ProviderTableSnapshot extends ProviderSnapshotMetadata {
  indexes?: ProviderIndexDefinition[];
  foreignKeys?: ProviderForeignKeyDefinition[];
  maxSnapshotBytes?: number | null;
  kind: 'table';
  document: TabularDocument;
}

export type ProviderRowValue = string | number | boolean | null;

export interface ProviderTableRows {
  replaceWhere?: Record<string, ProviderRowValue>;
  rows: Record<string, ProviderRowValue>[];
  asOf?: number;
  expiresAt?: number;
}

export interface ProviderRefreshResult {
  tables: Record<string, ProviderTableRows>;
  snapshots?: ProviderTableSnapshot[];
  unchangedSnapshots?: ProviderSnapshotMetadata[];
}

export interface ProviderTablesChangedEvent {
  providerId: string;
  definitionId: string;
  tables: string[];
}

export interface VaultQueryTableProvider<Request = Record<string, unknown>> {
  id: string;
  displayName: string;
  loadMode?: ProviderLoadMode;
  tables: ProviderTableDefinition[];
  definitionTables?: { format: 'csv' | 'json' };
  definitionBlock: ProviderDefinitionBlock<Request>;
  refresh(context: ProviderRefreshContext<Request>): Promise<ProviderRefreshResult>;
  whenIdle?: () => Promise<void>;
}

export interface TableProviderRegistration {
  providerId: string;
  tables: Array<{
    name: string;
  }>;
}

export interface TableProviderStatus {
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

export interface IndexedProviderDefinitionBlock {
  path: string;
  language: string;
  source: string;
  blockIndex: number;
  blockHash: string;
}
