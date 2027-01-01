import { App, Component, MarkdownPostProcessorContext } from 'obsidian';
import type { VaultQueryAPI } from '../VaultQueryAPI';
import type { VaultQueryPluginContext } from '../types/PluginContext';
import { BaseRenderer } from '../Renderers/BaseRenderer';
import { QueryRefreshRegistry } from '../Renderers/QueryRefreshRegistry';
import { cleanupRenderedOutput } from '../Renderers/RendererCleanup';
import { addFloatingButtons } from '../Renderers/OutputChrome';
import { getErrorMessage } from '../utils/ErrorMessages';
import { RenderVersionGuard, trackVaultQueryBlock, isBlockUnloaded } from './ProcessorUtils';

export abstract class BaseUserDefinedProcessor {
  protected component: Component;
  private renderGuard = new RenderVersionGuard();

  constructor(protected app: App, protected plugin: VaultQueryPluginContext) {
    this.component = new Component();
    this.component.load();
  }

  public process(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
    if (el.closest('.display-only')) {
      return;
    }

    cleanupRenderedOutput(el);
    const container = el.createDiv({ cls: this.getContainerClass() });

    trackVaultQueryBlock(container, ctx);

    void this.plugin.indexingReadiness.wait(container).then(() => {
      if (!isBlockUnloaded(container)) return this.renderWithRefresh(container, source, ctx);
    }).catch(error => {
      if (!isBlockUnloaded(container)) this.renderError(container, getErrorMessage(error));
    });
  }

  protected abstract getContainerClass(): string;

  protected abstract processContent(container: HTMLElement, source: string, ctx: MarkdownPostProcessorContext, renderVersion: number): void | Promise<void>;

  protected isCurrentRender(container: HTMLElement, renderVersion: number): boolean {
    return !isBlockUnloaded(container) && this.renderGuard.isCurrent(container, renderVersion);
  }

  protected requireApi(): VaultQueryAPI {
    const api = this.plugin.api;

    if (!api) {
      throw new Error('VaultQuery is not ready. The plugin may have been unloaded.');
    }

    return api;
  }

  protected renderError(container: HTMLElement, message: string): void {
    BaseRenderer.renderError(container, {
      title: 'Error',
      message
    });
  }

  private async renderWithRefresh(container: HTMLElement, source: string, ctx: MarkdownPostProcessorContext): Promise<void> {
    if (isBlockUnloaded(container)) return;
    const renderVersion = this.renderGuard.begin(container);

    cleanupRenderedOutput(container);

    const refresh = async () => {
      await this.renderWithRefresh(container, source, ctx);
    };

    QueryRefreshRegistry.register(container, { onRefresh: refresh });

    try {
      await this.processContent(container, source, ctx, renderVersion);
    }
    catch (error) {
      if (!this.isCurrentRender(container, renderVersion)) {
        return;
      }

      this.renderError(container, getErrorMessage(error));
    }

    if (!this.isCurrentRender(container, renderVersion)) {
      return;
    }

    addFloatingButtons(container, { onRefresh: refresh });
  }

  public unload(): void {
    this.component.unload();
  }
}
