import { MarkdownPostProcessorContext } from 'obsidian';
import { BaseUserDefinedProcessor } from './BaseUserDefinedProcessor';
import { parseSQLObjectName } from '../utils/SQLParsingUtils';
import { getErrorMessage } from '../utils/ErrorMessages';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { SlickGridRenderer } from '../Renderers/SlickGridRenderer';
import { BaseRenderer } from '../Renderers/BaseRenderer';
import { createOpenFileHandler } from './ProcessorUtils';
import type { RenderContext } from '../Renderers/BaseRenderer';

export class ViewCodeBlockProcessor extends BaseUserDefinedProcessor {
  protected getContainerClass(): string {
    return 'vaultquery-container vaultquery-view';
  }

  protected async processContent(container: HTMLElement, source: string, ctx: MarkdownPostProcessorContext, renderVersion: number): Promise<void> {
    const sql = source.trim();

    const viewName = parseSQLObjectName(sql, 'VIEW');

    if (!viewName) {
      this.renderError(container, 'vaultquery-view blocks must start with a CREATE VIEW ... AS statement');

      return;
    }

    try {
      await this.requireApi().registerNoteView(ctx.sourcePath, viewName, sql);
      if (!this.isCurrentRender(container, renderVersion)) return;

      await this.renderViewPreview(container, viewName, renderVersion, ctx.sourcePath);
    }
    catch (error) {
      if (!this.isCurrentRender(container, renderVersion)) {
        return;
      }

      this.renderError(container, `Failed to create view: ${getErrorMessage(error)}`);
    }
  }

  private async renderViewPreview(container: HTMLElement, viewName: string, renderVersion: number, sourcePath: string): Promise<void> {
    try {
      const limit = this.plugin.settings.viewPreviewLimit;

      const query = `SELECT * FROM ${quoteIdentifier(viewName)} LIMIT ${Math.max(1, limit)}`;
      const api = this.requireApi();
      const results = limit === 0 ? [] : await api.query(query);

      if (!this.isCurrentRender(container, renderVersion)) return;
      const dataFileColumns = results.length ? await api.getDataFileColumnNames(results) : undefined;

      if (!this.isCurrentRender(container, renderVersion)) {
        return;
      }

      const successDiv = container.createDiv({ cls: 'vaultquery-success' });

      successDiv.createEl('strong', { text: `View "${viewName}" created` });

      if (limit === 0) {
        successDiv.createEl('p', { text: 'View preview is disabled in settings.' });

        return;
      }

      if (results.length === 0) {
        successDiv.createEl('p', { text: 'View is empty (no rows)' });

        return;
      }

      const renderContext: RenderContext = {
        results,
        dataFileColumns,
        parsed: { query },
        container,
        app: this.app,
        openFile: createOpenFileHandler(this.app, sourcePath),
        settings: this.plugin.settings
      };

      SlickGridRenderer.render(renderContext);
    }
    catch (error) {
      if (!this.isCurrentRender(container, renderVersion)) {
        return;
      }

      BaseRenderer.renderError(container, {
        title: `View "${viewName}" created with errors`,
        message: getErrorMessage(error)
      });
    }
  }
}
