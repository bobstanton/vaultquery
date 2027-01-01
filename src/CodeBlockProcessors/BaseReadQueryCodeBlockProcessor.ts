import { refreshParameterOptions, registerParameterRefresh } from './ParametersCodeBlockProcessor';
import { configureQueryEditing, editingQuery } from '../Renderers/QueryEditing';
import { SlickGridRenderer } from '../Renderers/SlickGridRenderer';
import { resolveOutputParameters } from './OutputParameters';
import { processQueryBlock } from './QueryBlockLifecycle';
import { App, MarkdownPostProcessorContext, MarkdownRenderChild, parseYaml } from 'obsidian';
import { parseQueryBlock } from '../utils/QueryParsingUtils';
import { BaseRenderer } from '../Renderers/BaseRenderer';
import { QueryRenderer, RenderContext } from '../Renderers/QueryRenderer';
import { cleanupRenderedOutput } from '../Renderers/RendererCleanup';
import { createLoadingIndicator } from '../utils/IndexingUtils';
import { createOpenFileHandler, isBlockUnloaded, RenderVersionGuard, trackPendingWork } from './ProcessorUtils';
import type { VaultQueryPluginContext } from '../types/PluginContext';
import type { ParsedQuery, ParseQueryBlockOptions } from '../utils/QueryParsingUtils';
import { logger as rootLogger } from '../utils/logger';
import { hashString } from '../utils/StringUtils';
import { waitForConnected } from '../utils/DomAttachment';
import { QueryRefreshRegistry, registerQueryRefresh, resolveAutoRefreshSetting } from '../Renderers/QueryRefreshRegistry';
import type { VaultQueryAPI, QueryResult } from '../VaultQueryAPI';
import { ProviderSnapshotUnavailableError } from '../Providers/ProviderSnapshotUnavailableError';
import { PROVIDER_WAIT_CEILING_MS, renderProviderFreshness, renderProviderWaiting } from '../Renderers/ProviderStatusNotice';
import type { ProviderWaitingHandle } from '../Renderers/ProviderStatusNotice';
import { referencedNames, referencesRoot } from '../Parameters/ParameterOptions';
import { parameterControlsOptions } from '../Parameters/ParameterDefinitions';
import type { ParameterScope } from '../Parameters/ParameterTypes';

const logger = rootLogger.scope('QueryPerformance');

type ReadQueryOutputKind = NonNullable<ParseQueryBlockOptions['forceOutputKind']>;

const inFlightQueries = new Map<string, { revision: number; rows: Promise<QueryResult[]> }>();
const PARAMETER_REFRESH_DELAY_MS = 150;

function usesParameters(parsed: ParsedQuery): boolean {
  return parsed.parameters !== undefined || referencesRoot(parsed.query, 'parameter');
}

export abstract class BaseReadQueryCodeBlockProcessor {
  private renderGuard = new RenderVersionGuard();
  private renderedContainers = new WeakSet<HTMLElement>();
  private parameterScopes = new WeakMap<HTMLElement, Promise<ParameterScope | null>>();

  protected readonly language: string = 'vaultquery';

  public constructor(protected app: App, protected plugin: VaultQueryPluginContext) {}

  protected getParseOptions(): ParseQueryBlockOptions {
    return {};
  }

  protected afterRender(_container: HTMLElement): void {
    return;
  }

  protected executeQuery(api: VaultQueryAPI, query: string, sourcePath: string, scope: ParameterScope | null): Promise<QueryResult[]> {
    const key = `${sourcePath}\u0000${query}\u0000${scope ? JSON.stringify(scope.values(referencedNames(query, 'parameter') ?? undefined)) : ''}`;
    const revision = QueryRefreshRegistry.dataRevision();
    const shared = inFlightQueries.get(key);

    if (shared && shared.revision === revision) return shared.rows;

    const rows = scope ? api.query(query, sourcePath, { scope }) : api.query(query, sourcePath);

    inFlightQueries.set(key, { revision, rows });
    const release = (): void => { if (inFlightQueries.get(key)?.rows === rows) inFlightQueries.delete(key); };

    rows.then(release, release);

    return rows;
  }

  public async process(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
    await processQueryBlock(source, el, ctx, {
      language: this.language,
      app: this.app,
      plugin: this.plugin,
      prepare: container => {
        const parsed = parseQueryBlock(source, this.language, parseYaml, this.getParseOptions());

        if (!parsed.query) {
          container.createDiv({
            cls: 'vaultquery-empty',
            text: 'No query provided. Use ```vaultquery-help``` for examples.'
          });

          return;
        }

        return parsed;
      },
      render: (container, parsed) => this.processQueryInContainer(container, parsed, ctx)
    });
  }

  private readonly waiting = new WeakMap<HTMLElement, ProviderWaitingHandle>();

  protected async processQueryInContainer(container: HTMLElement, parsed: ParsedQuery, ctx: MarkdownPostProcessorContext): Promise<void> {
    const api = this.plugin.api;

    if (!api || isBlockUnloaded(container)) return;

    if (parsed.output?.options?.editingmode && SlickGridRenderer.editorFor(container)?.deferRefresh()) return;
    const renderVersion = this.renderGuard.begin(container);
    const current = () => !isBlockUnloaded(container) && this.renderGuard.isCurrent(container, renderVersion);
    const isFirstRender = !this.renderedContainers.has(container);
    const loading = isFirstRender && !this.waiting.has(container) ? createLoadingIndicator(container, 'Preparing query...') : undefined;
    let cancelVisibilityWait: (() => void) | undefined;
    const finishLoading = loading && trackPendingWork(container, () => {
      cancelVisibilityWait?.();
      loading.remove();
    });

    try {
      await api.waitForInitialQueryReadiness();
      if (!current() || !await waitForConnected(container, current)) return;
      const queryHash = hashString(parsed.query);
      const scope = await this.parameterScope(container, parsed, ctx);

      if (!current()) return;
      const Observer = container.ownerDocument?.defaultView?.IntersectionObserver;

      if (loading && Observer && this.language === 'vaultquery' && (parsed.output?.kind ?? 'table') === 'table') {
        await new Promise<void>(resolve => {
          const observer = new Observer(entries => {
            if (entries[entries.length - 1]?.isIntersecting) finish();
          }, { rootMargin: '100px', scrollMargin: '100px' });
          const finish = () => {
            observer.disconnect();
            cancelVisibilityWait = undefined;
            resolve();
          };

          cancelVisibilityWait = finish;
          observer.observe(container);
        });
        if (!current()) return;
      }

      loading?.setText('Running query...');
      const queryStartedAt = performance.now();
      const query = this.language === 'vaultquery' && this.plugin.settings.allowWriteOperations
        ? editingQuery(parsed) : parsed.query;
      const results = await this.executeQuery(api, query, ctx.sourcePath, scope);

      if (!current()) return;
      loading?.setText('Rendering results...');
      const dataFileColumns = await api.getDataFileColumnNames(results);
      const renderedQuery = await resolveOutputParameters(parsed, this.app, ctx.sourcePath);
      const queryMs = performance.now() - queryStartedAt;

      if (!current()) {
        return;
      }

      const renderContext: RenderContext = {
        results,
        dataFileColumns,
        parsed: renderedQuery,
        container,
        app: this.app,
        openFile: createOpenFileHandler(this.app, ctx.sourcePath),
        settings: this.plugin.settings,
        sourcePath: ctx.sourcePath,
        onRefresh: async force => {
          if (force && scope && parsed.parameters !== undefined) await refreshParameterOptions(scope);

          await this.processQueryInContainer(container, parsed, ctx);
        }
      };

      if (this.language === 'vaultquery' && parsed.output?.options?.editingmode) {
        await configureQueryEditing(renderContext, api);
        if (!current() || SlickGridRenderer.editorFor(container)?.deferRefresh()) return;
      }

      const renderStartedAt = performance.now();

      await QueryRenderer.render(renderContext);
      if (!current()) return;
      finishLoading?.();
      this.stopWaiting(container);

      try {
        const statuses = await api.getQueryProviderStatus(parsed.query);

        if (current()) renderProviderFreshness(container, statuses);
      }
      catch (error) {
        logger.debug('Provider freshness is unavailable', error);
      }

      if (!current()) return;
      logger.debug('Query refresh phases', {
        queryHash,
        cacheState: isFirstRender ? 'cold' : 'warm',
        rows: results.length,
        columns: results.length > 0 ? Object.keys(results[0]).length : 0,
        queryMs: Math.round(queryMs),
        renderMs: Math.round(performance.now() - renderStartedAt),
        sourcePath: ctx.sourcePath,
      });

      this.renderedContainers.add(container);
      this.afterRender(container);
    }
    catch (error: unknown) {
      if (!current()) {
        return;
      }

      finishLoading?.();
      cleanupRenderedOutput(container);
      this.stopWaiting(container);

      if (error instanceof ProviderSnapshotUnavailableError) {
        if (error.providerWait) {
          const { status, timeoutMs } = error.providerWait;
          const startedAt = Date.now() - (PROVIDER_WAIT_CEILING_MS - timeoutMs);

          const notice = renderProviderWaiting(container, status, startedAt);
          const timer = window.setTimeout(() => {
            notice.stop();

            if (!isBlockUnloaded(container) && this.renderGuard.isCurrent(container, renderVersion)) {
              void this.processQueryInContainer(container, parsed, ctx);
            }
          }, timeoutMs);

          const stop = trackPendingWork(container, () => {
            window.clearTimeout(timer);
            notice.stop();
          });

          this.waiting.set(container, { stop });
        } else {
          BaseRenderer.renderQueryError(this.app, container, error, parsed.query, this.language);
        }

        QueryRefreshRegistry.register(container, {
          onRefresh: () => this.processQueryInContainer(container, parsed, ctx),
          autoRefresh: true,
        });

        return;
      }

      BaseRenderer.renderQueryError(this.app, container, error, parsed.query, this.language);
      registerQueryRefresh({ container, parsed, settings: this.plugin.settings, onRefresh: () => this.processQueryInContainer(container, parsed, ctx) });
    } finally {
      finishLoading?.();
    }
  }

  private parameterScope(container: HTMLElement, parsed: ParsedQuery, ctx: MarkdownPostProcessorContext): Promise<ParameterScope | null> {
    let scope = this.parameterScopes.get(container);

    if (!scope) {
      scope = usesParameters(parsed) ? this.openParameterScope(container, parsed, ctx) : Promise.resolve(null);
      this.parameterScopes.set(container, scope);
    }

    return scope;
  }

  private async openParameterScope(container: HTMLElement, parsed: ParsedQuery, ctx: MarkdownPostProcessorContext): Promise<ParameterScope> {
    const owner = new MarkdownRenderChild(container);

    ctx.addChild(owner);
    const scope = await this.plugin.parameters.openScope({ sourcePath: ctx.sourcePath, owner, declarations: parsed.parameters, order: ctx.getSectionInfo?.(container)?.lineStart });

    if (isBlockUnloaded(container)) return scope;

    if (parsed.parameters !== undefined && container.parentElement) {
      const host = createDiv({ cls: 'vaultquery-params-host' });
      const options = parsed.output?.options;

      container.parentElement.insertBefore(host, container);
      scope.renderControls(host, parameterControlsOptions(options?.queryparameterslayout, options?.queryparameterscollapsed));
      registerParameterRefresh(scope, host, owner, resolveAutoRefreshSetting(this.plugin.settings, parsed));
      owner.register(() => host.remove());
    }

    const names = referencedNames(parsed.query, 'parameter');

    scope.onChange(change => {
      if (!names || [...change.names].some(name => names.has(name))) void this.processQueryInContainer(container, parsed, ctx);
    }, { delayMs: PARAMETER_REFRESH_DELAY_MS });

    return scope;
  }

  private stopWaiting(container: HTMLElement): void {
    this.waiting.get(container)?.stop();
    this.waiting.delete(container);
  }
}

export function createForcedOutputProcessor(outputKind: ReadQueryOutputKind) {
  return class ForcedOutputCodeBlockProcessor extends BaseReadQueryCodeBlockProcessor {
    protected readonly language = `vaultquery-${outputKind}`;

    protected getParseOptions(): ParseQueryBlockOptions {
      return { forceOutputKind: outputKind };
    }
  };
}
