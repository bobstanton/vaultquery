import { QueryRefreshRegistry } from '../Renderers/QueryRefreshRegistry';
import type { ParameterScope } from '../Parameters/ParameterTypes';
import { isRecord } from '../utils/TypeGuards';
import { type Component, MarkdownRenderChild, parseYaml } from 'obsidian';
import type { MarkdownPostProcessorContext } from 'obsidian';
import { BaseRenderer } from '../Renderers/BaseRenderer';
import { parameterControlsOptions } from '../Parameters/ParameterDefinitions';
import { getErrorMessage } from '../utils/ErrorMessages';
import type { VaultQueryPluginContext } from '../types/PluginContext';

function optionQueries(scope: ParameterScope): Set<string> {
  return new Set(scope.definitions.flatMap(definition => definition.optionsQuery ? [definition.optionsQuery] : []));
}

export async function refreshParameterOptions(scope: ParameterScope): Promise<void> {
  await scope.refreshOptions?.(optionQueries(scope));
}

export function registerParameterRefresh(scope: ParameterScope, host: HTMLElement, owner: Component, autoRefresh: boolean): void {
  if (!autoRefresh || !scope.refreshOptions) return;
  const queries = optionQueries(scope);

  if (!queries.size) return;
  QueryRefreshRegistry.register(host, {
    sql: [...queries].join('\n;\n'), autoRefresh, onRefresh: () => refreshParameterOptions(scope),
  });
  owner.register(() => QueryRefreshRegistry.unregister(host));
}

export class ParametersCodeBlockProcessor {
  constructor(private readonly plugin: VaultQueryPluginContext) {}

  async process(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
    el.empty();
    let settings: Record<string, unknown>;

    try {
      const parsed: unknown = parseYaml(source);

      settings = isRecord(parsed) ? parsed : {};
    } catch (error) {
      BaseRenderer.renderError(el, { title: 'Parameters Error', message: getErrorMessage(error) });

      return;
    }

    if (settings.queryParameters === undefined) {
      BaseRenderer.renderError(el, { title: 'Parameters Error', message: 'Declare a queryParameters list.' });

      return;
    }

    const owner = new MarkdownRenderChild(el);

    let unloaded = false;

    owner.register(() => { unloaded = true; });
    ctx.addChild(owner);
    if (!this.plugin.api?.isIndexReady()) await this.plugin.indexingReadiness.wait(el);

    if (unloaded) return;
    const scope = await this.plugin.parameters.openScope({
      sourcePath: ctx.sourcePath,
      owner,
      declarations: settings.queryParameters,
      noteScoped: true,
      order: ctx.getSectionInfo(el)?.lineStart ?? 0,
    });

    if (unloaded) return;
    registerParameterRefresh(scope, el, owner, this.plugin.settings.autoRefreshOnIndexChange);
    scope.renderControls(el, parameterControlsOptions(settings.queryParametersLayout, settings.queryParametersCollapsed));
  }
}
