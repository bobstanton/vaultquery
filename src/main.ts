import { showPluginNotice } from './utils/PluginNotice';
import { Prec } from '@codemirror/state';
import { registerFileView } from 'obsidian-file-view/pane';
import { JsonFileView } from './Tabular/JsonFileView';
import { SQLiteFileView } from './Database/SQLiteFileView';
import { CsvFileView } from './Tabular/CsvFileView';
import { MarkdownPostProcessorContext, MarkdownRenderChild, MarkdownView, Plugin, debounce, loadPrism } from 'obsidian';
import { elapsedMs, moduleEvaluationStartedAt } from './utils/LoadTiming';
import { checkForRelease } from 'obsidian-update-notice';
import { subscribeAutocompleteSchemaChanges } from './utils/AutocompleteSchemaUtils';
import { VaultQueryAPI } from './VaultQueryAPI';
import type { EventRef } from './VaultQueryAPI';
import { VaultQuerySettings, mergeSettings, normalizeSettings } from './Settings/Settings';
import { VaultQuerySettingTab } from './Settings/SettingsTab';
import { SlickGridRenderer } from './Renderers/SlickGridRenderer';
import { ChartRenderer } from './Renderers/ChartRenderer';
import { PeleChartRenderer } from './Renderers/PeleChartRenderer';
import { DatabaseRecoveryManager } from './Managers/DatabaseRecoveryManager';
import { IndexingStateManager } from './Managers/IndexingStateManager';
import { QueryCodeBlockProcessor } from './CodeBlockProcessors/QueryCodeBlockProcessor';
import { WriteCodeBlockProcessor } from './CodeBlockProcessors/WriteCodeBlockProcessor';
import { LlmCodeBlockProcessor } from './CodeBlockProcessors/LlmCodeBlockProcessor';
import { ChartCodeBlockProcessor } from './CodeBlockProcessors/ChartCodeBlockProcessor';
import { BaseHelpCodeBlockProcessor } from './CodeBlockProcessors/BaseHelpCodeBlockProcessor';
import { HelpCodeBlockProcessor } from './CodeBlockProcessors/HelpCodeBlockProcessor';
import { SchemaCodeBlockProcessor } from './CodeBlockProcessors/SchemaCodeBlockProcessor';
import { MarkdownCodeBlockProcessor } from './CodeBlockProcessors/MarkdownCodeBlockProcessor';
import { CalendarCodeBlockProcessor } from './CodeBlockProcessors/CalendarCodeBlockProcessor';
import { ViewCodeBlockProcessor } from './CodeBlockProcessors/ViewCodeBlockProcessor';
import { FunctionCodeBlockProcessor } from './CodeBlockProcessors/FunctionCodeBlockProcessor';
import { FunctionHelpCodeBlockProcessor } from './CodeBlockProcessors/FunctionHelpCodeBlockProcessor';
import { ExamplesCodeBlockProcessor } from './CodeBlockProcessors/ExamplesCodeBlockProcessor';
import { ApiGuideCodeBlockProcessor } from './CodeBlockProcessors/ApiGuideCodeBlockProcessor';
import { TriggerCodeBlockProcessor } from './CodeBlockProcessors/TriggerCodeBlockProcessor';
import { TriggerHelpCodeBlockProcessor } from './CodeBlockProcessors/TriggerHelpCodeBlockProcessor';
import { sqlHighlightPlugin, disableAutoPairInVaultquery } from './Editor/SqlHighlightExtension';
import { registerProviderDefinitionLanguage } from './Constants/EditorConstants';
import { REMOTE_DATA_LANGUAGES } from './Constants/RemoteDataLanguages';
import { createInlineButtonExtension, processReadingViewInlineButtons } from './Editor/InlineButtonExtension';
import { createInlineQueryExtension, processReadingViewInlineQueries } from './Editor/InlineQueryExtension';
import { createVaultQueryCompletionExtension } from './Editor/VaultQueryCompletionExtension';
import type { SqlCompletionProvider } from './Editor/SqlCompletionTypes';
import { registerVaultQueryCliHandlers } from './Services/CliQueryService';
import { IndexingReadiness } from './Services/IndexingReadiness';
import { logger as rootLogger } from './utils/logger';
import { isRecord } from './utils/TypeGuards';
import * as chartHelp from './generated-help/vaultquery-chart-help.generated';
import * as calendarHelp from './generated-help/vaultquery-calendar-help.generated';

import 'obsidian-file-view/styles.css';
import './styles.css';
import './slickgrid-obsidian-theme.css';

import { VAULTQUERY_API_READY_EVENT, getDeclaredProviderBlockLanguages } from './helpers';
import { ParameterService } from './Parameters/ParameterService';
import { builtinParameterControls, renderParameterControls } from './Parameters/ParameterControls';
import { ParametersCodeBlockProcessor } from './CodeBlockProcessors/ParametersCodeBlockProcessor';
export { declareVaultQueryProviderBlockLanguages, getVaultQueryAPI, waitForVaultQueryAPI, registerVaultQueryTableProviders, VAULTQUERY_API_READY_EVENT } from './helpers';
export type { ManagedVaultQueryTableProviderRegistration, RegisterVaultQueryTableProvidersOptions, VaultQueryAppLike, VaultQueryProviderRegistrationLogger, WaitForAPIOptions } from './helpers';

declare const activeDocument: Document;

async function loadPrismLanguages(): Promise<Record<string, unknown> | null> {
  const prism: unknown = await loadPrism();

  return isRecord(prism) && isRecord(prism.languages) ? prism.languages : null;
}

const logger = {
  lifecycle: rootLogger.scope('Lifecycle'),
  provider: rootLogger.scope('ProviderTables'),
};

interface MarkdownBlockProcessor {
  process(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): void | Promise<void>;
}

interface UnloadableProcessor {
  unload(): void;
}

interface ProcessorRegistration {
  language: string;
  processor: MarkdownBlockProcessor;
  unloadOnPluginUnload?: boolean;
}

export default class VaultQueryPlugin extends Plugin {
  private static readonly SETTINGS_REINDEX_DEBOUNCE_MS = 1000;

  public api: VaultQueryAPI | null = null;
  public readonly parameters = new ParameterService((sql, sourcePath, bindings) => {
    if (!this.api) throw new Error('VaultQuery is not ready.');

    return this.api.query(sql, sourcePath, { bindings });
  }, renderParameterControls, builtinParameterControls(this.app));
  public settings!: VaultQuerySettings;
  public indexingStateManager!: IndexingStateManager;
  private databaseRecoveryManager!: DatabaseRecoveryManager;
  private invalidateCompletionSchemaCache: (() => void) | null = null;
  private completeSql!: SqlCompletionProvider;
  private providerTablesEnabled = false;
  private settingsReindexPending = false;
  private settingsReindexDebouncer = debounce(() => {
    void this.runPendingSettingsReindex();
  }, VaultQueryPlugin.SETTINGS_REINDEX_DEBOUNCE_MS, true);

  public readonly indexingReadiness: IndexingReadiness = new IndexingReadiness(this);
  private registeredProviderBlockLanguages = new Set<string>();
  private readonly pendingProviderDefinitionBlocks = new Map<HTMLElement, { language: string; source: string; ctx: MarkdownPostProcessorContext }>();
  private pendingPreviewLanguages = new Set<string>();
  private rerenderPreviewsAfterLanguageRegistration = debounce(() => {
    const languages = this.pendingPreviewLanguages;

    this.pendingPreviewLanguages = new Set();
    this.rerenderMarkdownPreviews(languages);
  }, 100, true);
  private schemaEventRefs: EventRef[] = [];
  private loadedAt = 0;
  private settingsStatusRef?: EventRef;
  private settingTab!: VaultQuerySettingTab;
  private processorRegistrations: ProcessorRegistration[] = [];
  private unloadableProcessors: UnloadableProcessor[] = [];

  public async loadSettings() {
    const savedData: unknown = await this.loadData();

    this.settings = mergeSettings(savedData);

    normalizeSettings(this.settings);
    rootLogger.configure(this.settings.debugConsoleLogLevel);
  }

  public async saveSettings(options: { requiresFullReindex?: boolean } = {}) {
    normalizeSettings(this.settings);
    rootLogger.configure(this.settings.debugConsoleLogLevel);

    await this.api?.updateTriggerSettings();
    const csvUpdate = this.api?.updateCsvSettings()
      .catch(error => rootLogger.error('CSV settings could not be applied', error));

    await this.saveData(this.settings);
    await csvUpdate;

    try {
      await this.api?.updateProviderSettings();
      const enabled = this.settings.enableThirdPartyProviderTables;

      if (this.api && enabled && !this.providerTablesEnabled) this.app.workspace.trigger(VAULTQUERY_API_READY_EVENT);
      this.providerTablesEnabled = enabled;
    }
    catch (error) {
      rootLogger.error('Provider settings could not be applied', error);
    }

    try {
      await this.api?.updateOtherFileContentSettings();
    }
    catch (error) {
      rootLogger.error('File content settings could not be applied', error);
    }

    try {
      await this.api?.updateImageSettings();
    }
    catch (error) {
      rootLogger.error('Image metadata settings could not be applied', error);
    }

    try {
      await this.api?.updateExternalRootSettings();
    }
    catch (error) {
      rootLogger.error('External folder settings could not be applied', error);
    }

    if (options.requiresFullReindex) {
      this.scheduleSettingsReindex();
    }
  }

  private scheduleSettingsReindex(): void {
    this.settingsReindexPending = true;
    this.settingsReindexDebouncer();
  }

  private async runPendingSettingsReindex(): Promise<void> {
    if (!this.settingsReindexPending) {
      return;
    }

    if (!this.api || this.api.getIndexingStatus().isIndexing || this.indexingStateManager.hasPendingFileModifications()) {
      this.scheduleSettingsReindex();

      return;
    }

    this.settingsReindexPending = false;
    showPluginNotice('Rebuilding the index after settings changed…', 4000);

    try {
      await this.api.forceReindexVault();
      showPluginNotice('Index rebuilt', 3000);
    }
    catch (error) {
      logger.lifecycle.error('Failed to rebuild the index after settings changed', error);
      this.settingsReindexPending = true;
      showPluginNotice('Failed to rebuild the index after settings changed', 6000);
    }
  }

  private registerCodeBlockProcessors(): void {
    const queryProcessor = new QueryCodeBlockProcessor(this.app, this);
    const writeProcessor = new WriteCodeBlockProcessor(this.app, this);
    const llmProcessor = new LlmCodeBlockProcessor(this.app, this);
    const chartProcessor = new ChartCodeBlockProcessor(this.app, this);
    const chartHelpProcessor = new BaseHelpCodeBlockProcessor(this.app, this, 'vaultquery-chart-help', chartHelp);
    const helpProcessor = new HelpCodeBlockProcessor(this.app, this);
    const schemaProcessor = new SchemaCodeBlockProcessor(this.app, this);
    const markdownProcessor = new MarkdownCodeBlockProcessor(this.app, this);
    const calendarProcessor = new CalendarCodeBlockProcessor(this.app, this);
    const calendarHelpProcessor = new BaseHelpCodeBlockProcessor(this.app, this, 'vaultquery-calendar-help', calendarHelp);
    const viewProcessor = new ViewCodeBlockProcessor(this.app, this);
    const functionProcessor = new FunctionCodeBlockProcessor(this.app, this);
    const functionHelpProcessor = new FunctionHelpCodeBlockProcessor(this.app, this);
    const examplesProcessor = new ExamplesCodeBlockProcessor(this.app);
    const apiGuideProcessor = new ApiGuideCodeBlockProcessor(this.app, this);
    const triggerProcessor = new TriggerCodeBlockProcessor(this.app, this);
    const triggerHelpProcessor = new TriggerHelpCodeBlockProcessor(this.app, this);
    const parametersProcessor = new ParametersCodeBlockProcessor(this);

    this.processorRegistrations = [
      { language: 'vaultquery', processor: queryProcessor },
      { language: 'vaultquery-help', processor: helpProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-chart', processor: chartProcessor },
      { language: 'vaultquery-chart-help', processor: chartHelpProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-write', processor: writeProcessor },
      { language: 'vaultquery-nl', processor: llmProcessor },
      { language: 'vaultquery-schema', processor: schemaProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-markdown', processor: markdownProcessor },
      { language: 'vaultquery-markdown-help', processor: helpProcessor },
      { language: 'vaultquery-calendar', processor: calendarProcessor },
      { language: 'vaultquery-calendar-help', processor: calendarHelpProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-view', processor: viewProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-function', processor: functionProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-function-help', processor: functionHelpProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-examples', processor: examplesProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-api-help', processor: apiGuideProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-trigger', processor: triggerProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-trigger-help', processor: triggerHelpProcessor, unloadOnPluginUnload: true },
      { language: 'vaultquery-parameters', processor: parametersProcessor },
    ];

    this.unloadableProcessors = this.processorRegistrations
      .filter((registration): registration is ProcessorRegistration & { processor: UnloadableProcessor } => registration.unloadOnPluginUnload === true
      )
      .map(registration => registration.processor);

    for (const { language, processor } of this.processorRegistrations) {
      this.registerMarkdownCodeBlockProcessor(language, (source, el, ctx) => processor.process(source, el, ctx));
    }
  }

  private async registerProviderDefinitionPrismLanguage(language: string): Promise<void> {
    const languages = await loadPrismLanguages();

    if (!languages || languages[language]) {
      return;
    }

    languages[language] = {
      comment: /#.*/,
      property: /^[ \t]*[^:\n]+(?=\s*:)/m,
      punctuation: /:/,
      color: /rgba?\([^)]+\)|#[0-9a-fA-F]{3,8}/,
      boolean: /\b(true|false)\b/i,
      number: /\b\d+(\.\d+)?\b/,
      string: /.+/
    };
  }

  public async onload(): Promise<void> {
    try {
      const onloadStartedAt = performance.now();

      await this.loadSettings();

      for (const [enabled, View, extensions] of [
        [this.settings.csvViewer, CsvFileView, ['csv']],
        [this.settings.jsonViewer, JsonFileView, ['json']],
        [this.settings.sqliteViewer, SQLiteFileView, SQLiteFileView.extensions],
      ] as const) {
        if (!enabled) continue;
        registerFileView(this, View.type, extensions, (leaf, accepts) => new View(leaf, this.settings, accepts), (extension, error) => {
          logger.lifecycle.warn('Could not register viewer for .' + extension, error);
          showPluginNotice('Could not register .' + extension + ' files.');
        });
      }

      const settingsLoadedAt = performance.now();

      this.registerEvent(this.app.vault.on('rename', (file, oldPath) => this.parameters.store.rename(oldPath, file.path)));
      this.registerEvent(this.app.vault.on('delete', file => this.parameters.store.delete(file.path)));
      this.registerHoverLinkSource('vaultquery', { display: 'VaultQuery', defaultMod: true });
      this.registerEditorExtension(sqlHighlightPlugin);
      this.registerEditorExtension(disableAutoPairInVaultquery);
      this.registerEditorExtension(Prec.high([createInlineButtonExtension(this), createInlineQueryExtension(this)]));
      registerVaultQueryCliHandlers(this);
      const completion = createVaultQueryCompletionExtension(this);

      this.invalidateCompletionSchemaCache = completion.invalidateSchemaCache;
      this.completeSql = completion.completeSql;
      this.registerEditorExtension(completion.extension);

      this.addCommand({
        id: 'copy-debug-log',
        name: 'Copy debug log to clipboard',
        callback: async () => {
          try {
            const entryCount = await rootLogger.copyToClipboard();

            showPluginNotice(`Debug log copied (${entryCount} entries)`, 3000);
          }
          catch (error) {
            rootLogger.scope('DebugLog').error('Failed to copy the debug log', error);
            showPluginNotice('Failed to copy the debug log', 5000);
          }
        },
      });

      this.settingTab = new VaultQuerySettingTab(this.app, this);
      this.addSettingTab(this.settingTab);

      this.indexingStateManager = new IndexingStateManager(this.app, this);

      this.databaseRecoveryManager = new DatabaseRecoveryManager({
        app: this.app,
        settings: this.settings,
        parameters: this.parameters,
        getApi: () => this.api,
        setApi: (api) => { this.api = api; },
        onApiRecreated: () => this.attachProviderIntegrationHooks(),
        reindexVault: () => this.indexAllNotes(),
        rerenderMarkdownPreviews: () => this.rerenderMarkdownPreviews(),
      });

      this.registerCodeBlockProcessors();

      this.declareProviderDefinitionBlockLanguages(['vaultquery-sqlite']);

      if (this.settings.enableRemoteDataReads) {
        this.declareProviderDefinitionBlockLanguages([...REMOTE_DATA_LANGUAGES]);
      }

      this.declareProviderDefinitionBlockLanguages([...getDeclaredProviderBlockLanguages()]);

      this.registerMarkdownPostProcessor((element, context) => {
        processReadingViewInlineQueries(this, element, context);
        processReadingViewInlineButtons(this, element, context.sourcePath);
      });

      this.loadedAt = performance.now();
      logger.lifecycle.info('Plugin loaded', { moduleMs: elapsedMs(moduleEvaluationStartedAt, onloadStartedAt), settingsMs: elapsedMs(onloadStartedAt, settingsLoadedAt),
        registerMs: elapsedMs(settingsLoadedAt, this.loadedAt), onloadMs: elapsedMs(onloadStartedAt, this.loadedAt) });

      this.app.workspace.onLayoutReady(() => {
        void this.initializePlugin();
      });

      void checkForRelease(this, {
        settings: () => this.settings,
        onError: error => logger.lifecycle.debug('Could not check for a VaultQuery release', error),
      });
    }

    catch (error) {
      logger.lifecycle.error('Failed to load VaultQuery plugin', error);
      showPluginNotice('Failed to load the plugin. See the console for details.', 8000);

      throw error;
    }
  }

  /**
   * Wait for Obsidian's metadata cache to be fully populated.
   * Indexing after this point can use cached headings, links, tags, etc.,
   * which significantly improves performance.
   */
  private waitForMetadataCache(): Promise<'cached' | 'timeout' | 'resolved'> {
    return new Promise((resolve) => {
      if (this.app.metadataCache.resolvedLinks) {
        const hasEntries = Object.keys(this.app.metadataCache.resolvedLinks).length > 0;

        if (hasEntries) {
          resolve('cached');

          return;
        }
      }

      const timeout = window.setTimeout(() => {
        this.app.metadataCache.offref(eventRef);
        resolve('timeout');
      }, 5000);

      const eventRef = this.app.metadataCache.on('resolved', () => {
        window.clearTimeout(timeout);
        this.app.metadataCache.offref(eventRef);
        resolve('resolved');
      });
    });
  }

  private scheduleStartupIndexing(): void {
    // Use a cancelable macrotask so Obsidian can finish layout work before indexing starts.
    const timeout = window.setTimeout(() => {
      void (async () => {
        if (!this.api) return;

        try {
          await this.indexAllNotes();
        }
        catch (error) {
          logger.lifecycle.error('Startup indexing failed', error);
        }
        finally {
          this.indexingStateManager.clearStartupIndexingTimeout();
        }
      })();
    }, 0);

    this.indexingStateManager.setStartupIndexingTimeout(timeout);
  }

  private async initializePlugin(): Promise<void> {
    try {
      const startedAt = performance.now();

      this.api = await VaultQueryAPI.create(this.app, this.settings, { parameters: this.parameters });
      const apiCreatedAt = performance.now();

      logger.lifecycle.info(`API created: enableThirdPartyProviderTables=${this.settings.enableThirdPartyProviderTables}`);
      this.attachProviderIntegrationHooks();

      this.indexingStateManager.setupFileWatchers();

      this.setupVisibilityHandler();
      await this.databaseRecoveryManager.recordCurrentHealth(this.api);
      const initializedAt = performance.now();

      logger.lifecycle.info('Plugin initialized', { layoutWaitMs: elapsedMs(this.loadedAt, startedAt), apiMs: elapsedMs(startedAt, apiCreatedAt),
        healthMs: elapsedMs(apiCreatedAt, initializedAt), initializeMs: elapsedMs(startedAt, initializedAt), sinceModuleStartMs: elapsedMs(moduleEvaluationStartedAt, initializedAt) });

      if (this.settings.indexingInterval === 'startup' || this.settings.indexingInterval === 'realtime') {
        const metadataReason = await this.waitForMetadataCache();

        logger.lifecycle.info('Startup metadata wait finished', { metadataReason, metadataWaitMs: elapsedMs(initializedAt) });
        this.scheduleStartupIndexing();
      }
    }

    catch (error) {
      logger.lifecycle.error('Failed to initialize plugin', error);
      showPluginNotice('Failed to initialize the plugin. See the console for details.', 8000);
    }
  }

  private registerProviderDefinitionBlockLanguage(language: string): void {
    if (this.registeredProviderBlockLanguages.has(language)) {
      logger.provider.debug(`Provider definition block language already registered: ${language}`);

      return;
    }

    logger.provider.info(`Registering provider definition block language: ${language}`);
    this.registeredProviderBlockLanguages.add(language);
    registerProviderDefinitionLanguage(language);
    this.invalidateCompletionSchemaCache?.();
    void this.registerProviderDefinitionPrismLanguage(language);

    this.registerMarkdownCodeBlockProcessor(language, (source, el, ctx) => {
      if (!this.api) {
        const block = { language, source, ctx };
        const owner = new MarkdownRenderChild(el);

        this.pendingProviderDefinitionBlocks.set(el, block);
        owner.register(() => {
          if (this.pendingProviderDefinitionBlocks.get(el) === block) this.pendingProviderDefinitionBlocks.delete(el);
        });
        ctx.addChild(owner);

        return;
      }

      void this.api.renderTableProviderDefinitionBlock(language, source, el, ctx);
    });

    if (this.app.workspace.layoutReady) {
      this.pendingPreviewLanguages.add(language.toLowerCase());
      this.rerenderPreviewsAfterLanguageRegistration();
    }
  }

  public declareProviderDefinitionBlockLanguages(languages: readonly string[]): void {
    for (const language of languages) {
      this.registerProviderDefinitionBlockLanguage(language);
    }
  }

  private rerenderMarkdownPreviews(languages?: ReadonlySet<string>): void {
    let rerendered = 0;

    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      if (leaf.view instanceof MarkdownView && leaf.view.getMode() === 'preview') {
        if (languages) {
          const view = leaf.view;
          const fences = view.getViewData().matchAll(/(?:```+|~~~+)[ \t]*([^\s`~]+)/g);

          if (![...fences].some(match => languages.has(match[1].toLowerCase()))
            && ![...languages].some(language => view.containerEl.getElementsByClassName('language-' + language).length)) continue;
        }

        leaf.view.previewMode.rerender(true);
        rerendered++;
      }
    }

    logger.provider.debug(`Rerendered ${rerendered} markdown preview(s)`);
  }

  private setupVisibilityHandler(): void {
    this.registerDomEvent(activeDocument, 'visibilitychange', () => {
      if (activeDocument.visibilityState === 'visible') {
        void this.databaseRecoveryManager.handleResume();
      }
    });
  }

  public onunload() {
    this.pendingProviderDefinitionBlocks.clear();

    try {
      this.settingsReindexDebouncer.cancel();
      this.indexingReadiness.dispose();

      if (this.api) {
        this.api.setIndexingStatus(false);
      }

      this.indexingStateManager.cleanup();
      this.schemaEventRefs.forEach(ref => this.api?.off(ref));
      this.schemaEventRefs = [];

      for (const processor of this.unloadableProcessors) {
        processor.unload();
      }

      SlickGridRenderer.cleanup();
      ChartRenderer.cleanup();
      PeleChartRenderer.cleanup();

      if (this.api) {
        void this.api.close().catch(error => logger.lifecycle.error('Error closing database during unload', error));
      }

      this.api = null;
    }

    catch (error) {
      logger.lifecycle.error('Error during plugin unload', error);
    }
  }

  private setupSettingsStatusUpdates(): void {
    if (!this.api) return;
    if (this.settingsStatusRef) this.api.off(this.settingsStatusRef);
    this.settingsStatusRef = this.api.on('external-roots-changed', () => this.settingTab.refreshExternalStatus());
    this.settingTab.update();
  }

  private setupAutocompleteSchemaInvalidation(): void {
    if (!this.api || !this.invalidateCompletionSchemaCache) {
      return;
    }

    this.schemaEventRefs.forEach(ref => this.api?.off(ref));

    this.schemaEventRefs = subscribeAutocompleteSchemaChanges(this.api, () => this.invalidateCompletionSchemaCache?.());
    this.schemaEventRefs.push(this.api.on('database-changed', () => this.invalidateCompletionSchemaCache?.()));
  }

  private attachProviderIntegrationHooks(): void {
    if (!this.api) {
      return;
    }

    this.api.setProviderBlockLanguageRegistrar((language) => {
      this.registerProviderDefinitionBlockLanguage(language);
    });

    this.api.setSqlCompletionProvider(this.completeSql);

    this.setupAutocompleteSchemaInvalidation();
    this.setupSettingsStatusUpdates();

    if (this.pendingProviderDefinitionBlocks.size) {
      logger.provider.debug('Rendering queued provider blocks', { count: this.pendingProviderDefinitionBlocks.size });

      for (const [el, block] of this.pendingProviderDefinitionBlocks) {
        void this.api.renderTableProviderDefinitionBlock(block.language, block.source, el, block.ctx);
      }

      this.pendingProviderDefinitionBlocks.clear();
    }

    this.providerTablesEnabled = this.settings.enableThirdPartyProviderTables;
    this.app.workspace.trigger(VAULTQUERY_API_READY_EVENT);
  }

  private async indexAllNotes() {
    if (!this.api) {
      return;
    }

    const status = this.api.getIndexingStatus();

    if (status.isIndexing) {
      return;
    }

    const startedAt = performance.now();
    const isFirstRun = !await this.api.hasIndexedNotes();

    logger.lifecycle.info('Checked for indexed notes', { isFirstRun, checkMs: elapsedMs(startedAt) });

    if (isFirstRun) {
      await this.api.forceReindexVault();
    }
    else {
      await this.api.reindexVault();
    }
  }
}
