import type { EnabledFeatures } from '../Database/DatabaseSchema';
import type { LlmSettings, LlmProviderConfig } from '../LLM/LlmTypes';
import { DEFAULT_LLM_SETTINGS } from '../LLM/LlmTypes';
import { isOneOf } from '../Database/QueryValues';
import { normalizeConsoleLogLevel, type ConsoleLogLevel } from 'obsidian-debug-logger';
import { dataFileSizeLimitBytes, dataFileDefaultSizeMiB } from '../Tabular/TabularLimits';
import { normalizeFileExtensions } from '../OtherFiles/OtherFileContentSettings';
import { normalizeExternalRoots } from '../External/ExternalRootSettings';
import type { ExternalRoot } from '../External/ExternalRootSettings';
import { isRecord } from '../utils/TypeGuards';

export const getPluginDir = (configDir: string): string => `${configDir}/plugins/vaultquery`;
export const getDatabaseDir = (configDir: string): string => `${getPluginDir(configDir)}/storage`;
export const getDatabasePath = (configDir: string): string => `${getDatabaseDir(configDir)}/database.db`;

export type { EnabledFeatures };

export const WASM_SOURCES = ['auto', 'cdn', 'local'] as const;
export type WasmSource = typeof WASM_SOURCES[number];
export const INDEXING_INTERVALS = ['realtime', 'manual', 'startup'] as const;
export const DATABASE_STORAGES = ['memory', 'disk'] as const;

export interface WasmSettings {
  source: WasmSource;
  cacheLocally: boolean;
  customPath: string;
}

export interface VaultQuerySettings {
  indexingInterval: typeof INDEXING_INTERVALS[number];
  excludePatterns: string[];
  maxFileSizeKB: number;
  providerStorageLimitMiB: number;
  csvViewer: boolean;
  jsonViewer: boolean;
  sqliteViewer: boolean;
  enableDataFileReads: boolean;
  enableAttachedDatabases: boolean;
  enableRemoteDataReads: boolean;
  dataFileMaxSizeMiB: number;
  otherFileContentExtensions: string[];
  indexImageMetadata: boolean;
  enableExifKit: boolean;
  externalRoots: ExternalRoot[];
  databaseStorage: typeof DATABASE_STORAGES[number];
  enabledFeatures: EnabledFeatures;
  allowAttachedDatabaseWrites: boolean;
  allowWriteOperations: boolean;
  allowDeleteNotes: boolean;
  enableJavaScriptFunctions: boolean;
  workerQueries: boolean;
  enableJavaScriptRendering: boolean;
  enableTriggers: boolean;
  enableThirdPartyProviderTables: boolean;
  enableInlineButtons: boolean;
  enableCli: boolean;
  enableCliWriteOperations: boolean;
  inlineButtonDebounceMs: number;
  enableDynamicTableViews: boolean;
  autoRefreshOnIndexChange: boolean;
  viewPreviewLimit: number;
  exportFolder: string;
  wasm: WasmSettings;
  llm: LlmSettings;
  backgroundIndexing: boolean;
  debugConsoleLogLevel: ConsoleLogLevel;
  checkForUpdates: boolean;
}

export function normalizeExportFolder(folder: string): string {
  return folder.replace(/^\/+|\/+$/g, '').trim();
}

export function normalizeSettings(settings: VaultQuerySettings): void {
  settings.enableDataFileReads = settings.enableDataFileReads === true;
  settings.enableRemoteDataReads = settings.enableRemoteDataReads === true;
  settings.indexImageMetadata = settings.indexImageMetadata === true;
  settings.externalRoots = normalizeExternalRoots(settings.externalRoots);
  settings.otherFileContentExtensions = normalizeFileExtensions(settings.otherFileContentExtensions);
  settings.exportFolder = normalizeExportFolder(settings.exportFolder);

  if (dataFileSizeLimitBytes(settings.dataFileMaxSizeMiB) === null) settings.dataFileMaxSizeMiB = dataFileDefaultSizeMiB;

  if (!settings.enabledFeatures.indexContent) {
    settings.enabledFeatures.indexTables = false;
    settings.enabledFeatures.indexTasks = false;
    settings.enableDynamicTableViews = false;
  }

  if (!settings.enabledFeatures.indexTables) {
    settings.enableDynamicTableViews = false;
  }

  if (settings.indexingInterval !== 'realtime') {
    settings.allowWriteOperations = false;
    settings.allowDeleteNotes = false;
    settings.enableInlineButtons = false;
  }

  if (!settings.allowWriteOperations) {
    settings.allowDeleteNotes = false;
    settings.enableTriggers = false;
    settings.enableInlineButtons = false;
    settings.enableCliWriteOperations = false;
    settings.llm.allowWriteOperations = false;
  }

  if (!settings.enableCli) {
    settings.enableCliWriteOperations = false;
  }

  const llm = settings.llm;

  llm.providers = llm.providers.filter(provider => provider.name.trim() !== ''
    && provider.url.trim() !== '');

  if (llm.providers.length === 0) {
    llm.defaultProviderId = null;
  }
  else if (!llm.providers.some(provider => provider.id === llm.defaultProviderId)) {
    llm.defaultProviderId = llm.providers[0].id;
  }
}

export const DEFAULT_SETTINGS: VaultQuerySettings = {
  indexingInterval: 'realtime',
  excludePatterns: [],
  maxFileSizeKB: 1000,
  providerStorageLimitMiB: 256,
  csvViewer: true,
  jsonViewer: true,
  sqliteViewer: true,
  enableDataFileReads: false,
  enableAttachedDatabases: false,
  enableRemoteDataReads: false,
  dataFileMaxSizeMiB: dataFileDefaultSizeMiB,
  otherFileContentExtensions: [],
  indexImageMetadata: false,
  enableExifKit: true,
  externalRoots: [],
  databaseStorage: 'memory',
  enabledFeatures: {
    indexContent: true,
    indexFrontmatter: true,
    indexTables: false,
    indexTasks: true,
    indexHeadings: true,
    indexLinks: false,
    indexUnresolvedLinks: false,
    indexEmbeds: false,
    indexTags: true,
    indexListItems: false,
    indexBlocks: false
  },
  allowAttachedDatabaseWrites: false,
  allowWriteOperations: false,
  allowDeleteNotes: false,
  enableJavaScriptFunctions: false,
  workerQueries: true,
  enableJavaScriptRendering: false,
  enableTriggers: false,
  enableThirdPartyProviderTables: false,
  enableInlineButtons: false,
  enableCli: false,
  enableCliWriteOperations: false,
  inlineButtonDebounceMs: 500,
  enableDynamicTableViews: false,
  autoRefreshOnIndexChange: false,
  viewPreviewLimit: 10,
  exportFolder: 'VaultQuery Exports',
  wasm: {
    source: 'auto',
    cacheLocally: true,
    customPath: ''
  },
  llm: DEFAULT_LLM_SETTINGS,
  backgroundIndexing: true,
  debugConsoleLogLevel: 'warn',
  checkForUpdates: true
};

function isProvider(value: unknown): value is LlmProviderConfig {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string' && typeof value.url === 'string'
    && (value.model === undefined || typeof value.model === 'string') && (value.apiKey === undefined || typeof value.apiKey === 'string');
}

function loadPrimitives(target: object, saved: Record<string, unknown>): void {
  for (const [key, initial] of Object.entries(target)) {
    const value = saved[key];

    if (typeof initial === 'boolean' && typeof value === 'boolean' || typeof initial === 'number' && typeof value === 'number' && Number.isFinite(value)) {
      Reflect.set(target, key, value);
    }
  }
}

export function mergeSettings(saved: unknown): VaultQuerySettings {
  const settings = structuredClone(DEFAULT_SETTINGS);

  if (!isRecord(saved)) return settings;
  loadPrimitives(settings, saved);

  if (!Number.isSafeInteger(settings.providerStorageLimitMiB) || settings.providerStorageLimitMiB < 1) settings.providerStorageLimitMiB = DEFAULT_SETTINGS.providerStorageLimitMiB;
  if (isRecord(saved.enabledFeatures)) loadPrimitives(settings.enabledFeatures, saved.enabledFeatures);
  if (isOneOf(INDEXING_INTERVALS, saved.indexingInterval)) settings.indexingInterval = saved.indexingInterval;
  if (isOneOf(DATABASE_STORAGES, saved.databaseStorage)) settings.databaseStorage = saved.databaseStorage;
  if (typeof saved.exportFolder === 'string') settings.exportFolder = saved.exportFolder;
  if (Array.isArray(saved.excludePatterns)) settings.excludePatterns = saved.excludePatterns.filter((item): item is string => typeof item === 'string');
  settings.externalRoots = normalizeExternalRoots(saved.externalRoots);
  settings.otherFileContentExtensions = normalizeFileExtensions(saved.otherFileContentExtensions);
  settings.debugConsoleLogLevel = normalizeConsoleLogLevel(saved.debugConsoleLogLevel);

  const { wasm, llm } = saved;

  if (isRecord(wasm)) {
    loadPrimitives(settings.wasm, wasm);
    if (isOneOf(WASM_SOURCES, wasm.source)) settings.wasm.source = wasm.source;
    if (typeof wasm.customPath === 'string') settings.wasm.customPath = wasm.customPath;
  }

  if (isRecord(llm)) {
    loadPrimitives(settings.llm, llm);
    if (Array.isArray(llm.providers)) settings.llm.providers = llm.providers.filter(isProvider);
    if (typeof llm.defaultProviderId === 'string') settings.llm.defaultProviderId = llm.defaultProviderId;
  }

  return settings;
}
