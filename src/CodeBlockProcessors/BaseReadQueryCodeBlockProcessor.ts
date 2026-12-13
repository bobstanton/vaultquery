import { resolveOutputParameters } from './OutputParameters';
import { processQueryBlock } from './QueryBlockLifecycle';
import { App, MarkdownPostProcessorContext, MarkdownRenderChild } from 'obsidian';
import { parseQueryBlock } from '../utils/QueryParsingUtils';
import { BaseRenderer } from '../Renderers/BaseRenderer';
import { QueryRenderer, RenderContext } from '../Renderers/QueryRenderer';
import { cleanupRenderedOutput } from '../Renderers/RendererCleanup';
import { createOpenFileHandler, isBlockUnloaded, RenderVersionGuard } from './ProcessorUtils';
import type { VaultQueryPluginContext } from '../types/PluginContext';
import type { ParsedQuery, ParseQueryBlockOptions } from '../utils/QueryParsingUtils';
import { logger as rootLogger } from '../utils/logger';
import { hashString } from '../utils/StringUtils';
import { waitForConnected } from '../utils/DomAttachment';
import { QueryRefreshRegistry } from '../Renderers/QueryRefreshRegistry';
import type { VaultQueryAPI, QueryResult } from '../VaultQueryAPI';
import { ProviderSnapshotUnavailableError } from '../Providers/ProviderSnapshotUnavailableError';
import { isProviderTableArriving, renderProviderFreshness, renderProviderWaiting } from '../Renderers/ProviderStatusNotice';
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
        const parsed = parseQueryBlock(source, this.language, this.getParseOptions());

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

  private readonly waitStartedAt = new WeakMap<HTMLElement, number>();
  private readonly waiting = new WeakMap<HTMLElement, ProviderWaitingHandle>();

  protected async processQueryInContainer(container: HTMLElement, parsed: ParsedQuery, ctx: MarkdownPostProcessorContext): Promise<void> {
    const api = this.plugin.api;

    if (!api) return;

    const renderVersion = this.renderGuard.begin(container);

    try {
      await api.waitForInitialQueryReadiness();
      if (!await waitForConnected(container, () => this.renderGuard.isCurrent(container, renderVersion))) return;
      const queryHash = hashString(parsed.query);
      const isFirstRender = !this.renderedContainers.has(container);
      const scope = await this.parameterScope(container, parsed, ctx);

      if (isBlockUnloaded(container) || !this.renderGuard.isCurrent(container, renderVersion)) return;
      const queryStartedAt = performance.now();
      const results = await this.executeQuery(api, parsed.query, ctx.sourcePath, scope);
      const dataFileColumns = await api.getDataFileColumnNames(results);
      const renderedQuery = await resolveOutputParameters(parsed, this.app, ctx.sourcePath);
      const queryMs = performance.now() - queryStartedAt;

      if (!this.renderGuard.isCurrent(container, renderVersion)) {
        return;
      }

      const renderContext: RenderContext = {
        results,
        dataFileColumns,
        parsed: renderedQuery,
        container,
        app: this.app,
        openFile: createOpenFileHandler(this.app),
        settings: this.plugin.settings,
        sourcePath: ctx.sourcePath,
        onRefresh: async () => {
          await this.processQueryInContainer(container, parsed, ctx);
        }
      };

      const renderStartedAt = performance.now();

      await QueryRenderer.render(renderContext);
      this.stopWaiting(container);
      this.waitStartedAt.delete(container);

      try {
        renderProviderFreshness(container, await api.getQueryProviderStatus(parsed.query));
      }
      catch (error) {
        logger.debug('Provider freshness is unavailable', error);
      }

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
      if (!this.renderGuard.isCurrent(container, renderVersion)) {
        return;
      }

      cleanupRenderedOutput(container);
      this.stopWaiting(container);

      if (error instanceof ProviderSnapshotUnavailableError) {
        if (!await this.showProviderWaiting(container, error)) {
          BaseRenderer.renderQueryError(this.app, container, error, parsed.query, this.language);
        }

        QueryRefreshRegistry.register(container, {
          onRefresh: () => this.processQueryInContainer(container, parsed, ctx),
          autoRefresh: true,
        });

        return;
      }

      this.waitStartedAt.delete(container);
      BaseRenderer.renderQueryError(this.app, container, error, parsed.query, this.language);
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
      owner.register(() => host.remove());
    }

    const names = referencedNames(parsed.query, 'parameter');

    scope.onChange(change => {
      if (!names || [...change.names].some(name => names.has(name))) void this.processQueryInContainer(container, parsed, ctx);
    }, { delayMs: PARAMETER_REFRESH_DELAY_MS });

    return scope;
  }

  private async showProviderWaiting(container: HTMLElement, error: ProviderSnapshotUnavailableError): Promise<boolean> {
    const api = this.plugin.api;

    if (!api || !error.tableName) return false;
    const startedAt = this.waitStartedAt.get(container) ?? Date.now();

    try {
      const statuses = await api.getTableProviderStatus();
      const key = error.tableName.toLowerCase();
      const status = statuses.find(candidate => candidate.tableName.toLowerCase() === key);

      if (!status || !isProviderTableArriving(status, Date.now() - startedAt)) return false;
      this.waitStartedAt.set(container, startedAt);
      this.waiting.set(container, renderProviderWaiting(container, status, startedAt));

      return true;
    }
    catch (statusError) {
      logger.debug('Provider status is unavailable while waiting', statusError);

      return false;
    }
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
