import { createWriteButtons } from './WriteButtons';
import { BaseRenderer } from './BaseRenderer';
import { previewPresentation, type PreviewPresentation } from './PreviewPresentation';
import { QueryRefreshRegistry, resolveAutoRefreshSetting } from './QueryRefreshRegistry';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { SlickGridRenderer } from './SlickGridRenderer';
import { getErrorMessage } from '../utils/ErrorMessages';
import { ConfirmationModal } from '../Modals/ConfirmationModal';
import { addFloatingButtons } from './OutputChrome';
import { exportNameFor } from './ExportMenu';
import type { RenderContext } from './BaseRenderer';
import { previewRowCount, previewTotalRowCount } from '../Services/PreviewService';
import type { PreviewResult } from '../Services/PreviewService';

export interface PreviewRenderContext extends RenderContext {
  onApply?: () => void | Promise<void>;
  onApplyPendingChange?: (pending: boolean) => void;
  onCancel?: () => void;
}

export class PreviewGridRenderer {
  static renderPreview(previewResult: PreviewResult, context: PreviewRenderContext): void {
    const { container } = context;
    const presentation = this.preparePresentation(previewResult);
    const data = presentation.rows;

    SlickGridRenderer.cleanupContainer(container);

    this.createSqlPreviewSection(previewResult, container, context);
    if (previewResult.op === 'multi') this.createStatementTable(container, context, previewResult.multiResults ?? [], data);
    else this.createPreviewGrid(container, context, presentation);
    this.createSummarySection(previewResult, container, presentation);
    this.createActionButtons(previewResult, container, context, presentation);

    addFloatingButtons(container, {
      results: data,
      columns: presentation.columns,
      dataFileColumns: previewResult.dataFileColumns,
      app: context.app,
      exportFolder: context.settings.exportFolder,
      exportName: exportNameFor(context),
      onRefresh: context.onRefresh,
    });

    if (context.onRefresh) {
      const operations = previewResult.multiResults ?? [previewResult];
      const targets = new Set(operations.map(operation => operation.table));

      QueryRefreshRegistry.register(container, {
        onRefresh: context.onRefresh,
        autoRefresh: resolveAutoRefreshSetting(context.settings, context.parsed),
        sql: [context.parsed?.query ?? '', ...[...targets].map(table => `SELECT * FROM ${quoteIdentifier(table)}`)].join(';\n'),
      });
    }
  }

  private static createSummarySection(previewResult: PreviewResult, container: HTMLElement, presentation: PreviewPresentation): void {
    const { op, table } = previewResult;
    const rowCount = previewRowCount(previewResult);

    let summaryText = '';
    let summaryClass = '';

    switch (op) {
      case 'insert':
        summaryText = `${rowCount} new row${rowCount !== 1 ? 's' : ''} will be inserted into table "${table}".`;
        summaryClass = 'vaultquery-summary-insert';
        break;
      case 'update': {
        const changedFieldCount = presentation.changedFields;

        if (rowCount === 0) {
          summaryText = 'No changes to apply. No rows matched the UPDATE statement.';
        }
        else if (changedFieldCount === 0) {
          summaryText = `No changes to apply. The ${rowCount} matching row${rowCount !== 1 ? 's' : ''} already ${rowCount !== 1 ? 'have' : 'has'} the specified values.`;
        }
        else {
          summaryText = `${rowCount} row${rowCount !== 1 ? 's' : ''} will be updated in table "${table}". ${changedFieldCount} field${changedFieldCount !== 1 ? 's' : ''} changed.`;
        }

        summaryClass = 'vaultquery-summary-update';
        break;
      }
      case 'delete':
        summaryText = rowCount === 0
          ? 'No rows matched the DELETE statement.'
          : `${rowCount} row${rowCount !== 1 ? 's' : ''} will be deleted from table "${table}".`;

        summaryClass = 'vaultquery-summary-delete';
        break;
      case 'multi': {
        const operations = previewResult.multiResults || [];
        const totalRows = previewTotalRowCount(operations);

        summaryText = totalRows
          ? `${totalRows} ${totalRows === 1 ? 'row' : 'rows'} affected across ${previewResult.sqlToApply.length} statements.`
          : 'No changes to apply.';
        summaryClass = 'vaultquery-summary-multi';
        break;
      }
    }

    container.createDiv({
      cls: `vaultquery-preview-summary ${summaryClass}`,
      text: summaryText
    });
  }

  private static createSqlPreviewSection(previewResult: PreviewResult, container: HTMLElement, context: PreviewRenderContext): void {
    const sqlStatements = previewResult.sqlToApply.map(statement => statement.sql);

    if (sqlStatements.length === 0) {
      if (!context.parsed.query.trim()) return;
      sqlStatements.push(context.parsed.query);
    }

    const sqlSection = container.createDiv({ cls: 'vaultquery-sql-preview-section' });

    sqlStatements.forEach((sql, index) => {
      if (sqlStatements.length > 1) {
        sqlSection.createDiv({
          cls: 'vaultquery-sql-statement-label',
          text: `Statement ${index + 1}:`
        });
      }

      const codeContainer = sqlSection.createDiv({ cls: 'vaultquery-sql-code-container' });

      BaseRenderer.renderSqlCodeBlock(context.app, codeContainer, sql);
    });
  }

  private static createPreviewGrid(container: HTMLElement, context: PreviewRenderContext, presentation: PreviewPresentation): void {
    if (presentation.rows.length === 0) {
      return;
    }

    const gridContainer = container.createDiv({ cls: 'vaultquery-grid' });

    try {
      const renderContext: RenderContext = {
        results: presentation.rows,
        dataFileColumns: presentation.columns,
        comparisons: presentation.comparisons,
        parsed: { query: '' },
        container: gridContainer,
        app: context.app,
        openFile: context.openFile,
        settings: context.settings
      };

      SlickGridRenderer.render(renderContext);
    }
    catch (error: unknown) {
      BaseRenderer.renderError(gridContainer, {
        title: 'Preview Error',
        message: `Preview rendering failed: ${getErrorMessage(error)}`
      });
    }
  }

  private static createStatementTable(container: HTMLElement, context: PreviewRenderContext, operations: PreviewResult[], rows: Record<string, unknown>[]): void {
    if (!rows.length) return;
    const wrapper = container.createDiv({ cls: 'vaultquery-statements' });
    const table = wrapper.createEl('table', { cls: 'vaultquery-table' });
    const header = table.createEl('thead').createEl('tr');
    const fields = Object.keys(rows[0]);
    const updates = operations.map(operation => operation.op === 'update' ? this.preparePresentation(operation) : undefined);
    const expandable = operations.map((operation, index) => Boolean(updates[index]?.rows.length ?? previewRowCount(operation)));
    const hasDetails = expandable.some(Boolean);

    const headings = hasDetails ? [...fields, 'Details'] : fields;

    for (const field of headings) header.createEl('th', { text: field, attr: { 'data-column': field } });

    const body = table.createEl('tbody');
    let expanded: { button: HTMLButtonElement; details: HTMLTableRowElement } | undefined;

    rows.forEach((values, index) => {
      const row = body.createEl('tr');

      for (const field of fields) row.createEl('td', { text: String(values[field]) });
      if (!hasDetails) return;
      const cell = row.createEl('td');

      if (!expandable[index]) {
        cell.setText('No changes');

        return;
      }

      const button = cell.createEl('button', { text: 'Show changes', attr: { type: 'button', 'aria-expanded': 'false' } });

      button.addEventListener('click', () => {
        if (expanded) {
          const previous = expanded;

          expanded = undefined;
          previous.button.setText('Show changes');
          previous.button.setAttribute('aria-expanded', 'false');
          SlickGridRenderer.cleanupContainer(previous.details);
          previous.details.remove();
          if (previous.button === button) return;
        }

        const details = body.createEl('tr', { cls: 'vaultquery-operation-details' });
        const panel = details.createEl('td');

        panel.colSpan = headings.length;
        row.after(details);
        expanded = { button, details };
        button.setText('Hide changes');
        button.setAttribute('aria-expanded', 'true');
        const presentation = updates[index] ?? this.preparePresentation(operations[index]);

        panel.style.setProperty('--vaultquery-detail-rows', String(Math.min(10, presentation.rows.length)));
        this.createPreviewGrid(panel, context, presentation);
      });
    });
  }

  private static preparePresentation(result: PreviewResult): PreviewPresentation {
    if (result.op === 'multi') return { rows: this.prepareMultiStatementData(result), changedFields: 0 };

    return previewPresentation(result, { columns: result.dataFileColumns, preserveText: Boolean(result.dataFileColumns),
      rowKey: result.dataFileColumns ? '_vq_row_id' : undefined });
  }

  private static prepareMultiStatementData(previewResult: PreviewResult): Record<string, unknown>[] {
    if (!previewResult.multiResults || previewResult.multiResults.length === 0) {
      return [];
    }

    const numbered = previewResult.multiResults.every(operation => operation.sqlToApply.length === 1);

    return previewResult.multiResults.map((result, index) => ({
      ...(numbered ? { '#': index + 1 } : {}),
      'Action': result.op.toUpperCase(),
      'Table': result.table,
      'Rows': previewRowCount(result),
    }));
  }

  private static createActionButtons(previewResult: PreviewResult, container: HTMLElement, context: PreviewRenderContext, presentation: PreviewPresentation): void {
    const { op, multiResults } = previewResult;

    let rowCount: number;

    if (op === 'multi' && multiResults) {
      rowCount = previewTotalRowCount(multiResults);
    }
    else {
      rowCount = previewRowCount(previewResult);
    }

    if (rowCount === 0) {
      return;
    }

    if (op === 'update') {
      const changedFieldCount = presentation.changedFields;

      if (changedFieldCount === 0) {
        return;
      }
    }

    const actions = createWriteButtons(container);

    let applyPending = false;

    actions.primary.addEventListener('click', () => {
      if (applyPending) return;
      applyPending = true;
      actions.update(false);
      context.onApplyPendingChange?.(true);

      void (async () => {
        try {
          if (await this.confirmApply(previewResult, context)) {
            container.scrollIntoView({ block: 'nearest', behavior: 'instant' });

            await context.onApply?.();
          }
        }
        finally {
          applyPending = false;
          actions.update(true);
          context.onApplyPendingChange?.(false);
        }
      })();
    });

    actions.cancel.addEventListener('click', () => {
      context.onCancel?.();
    });
  }

  private static async confirmApply(previewResult: PreviewResult, context: PreviewRenderContext): Promise<boolean> {
    const { op, table } = previewResult;
    const rowCount = previewRowCount(previewResult);

    let message = '';

    switch (op) {
      case 'insert':
        message = `Insert ${rowCount} row${rowCount !== 1 ? 's' : ''} into "${table}"?`;
        break;
      case 'update':
        message = `Update ${rowCount} row${rowCount !== 1 ? 's' : ''} in "${table}"?`;
        break;
      case 'delete':
        message = `Delete ${rowCount} row${rowCount !== 1 ? 's' : ''} from "${table}"?\n\nThis action cannot be undone.`;
        break;
      case 'multi': {
        const operations = previewResult.multiResults?.length || 0;
        const tables = new Set(previewResult.multiResults?.map(result => result.table));

        message = tables.size === 1
          ? `Execute ${operations} operations in "${[...tables][0]}"?`
          : `Execute ${operations} operations affecting multiple tables?`;

        break;
      }
    }

    const modal = new ConfirmationModal(context.app, message);

    return modal.waitForConfirmation();
  }
}
