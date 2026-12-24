import type { AcceptsExtension } from 'obsidian-file-view/pane';
import { SourceFileView } from './SourceFileView';
import type { WorkspaceLeaf } from 'obsidian';
import { BaseRenderer } from '../Renderers/BaseRenderer';
import { SlickGridRenderer } from '../Renderers/SlickGridRenderer';
import type { VaultQuerySettings } from '../Settings/Settings';
import { createOpenFileHandler } from '../CodeBlockProcessors/ProcessorUtils';
import { getErrorMessage } from '../utils/ErrorMessages';
import { parseCsv, serializeCsv } from './CsvCodec';
import { dataFileParseLimits } from './TabularLimits';
import { columnNames } from './TabularTypes';

export class CsvFileView extends SourceFileView {
  static readonly type = 'vaultquery-csv';

  constructor(leaf: WorkspaceLeaf, settings: VaultQuerySettings, accepts: AcceptsExtension) {
    super(leaf, settings, accepts, 'CSV');
    this.enablePreviewHistory();
  }

  getViewType(): string { return CsvFileView.type; }
  protected override commitPreview(): boolean { return SlickGridRenderer.editorFor(this.table)?.commit() ?? true; }
  protected override previewBusy(): boolean { return SlickGridRenderer.editorFor(this.table)?.busy() ?? false; }
  protected override clearPreview(): void { SlickGridRenderer.cleanupContainer(this.table); }

  protected renderPreview(source: string): void {
    this.clearPreview();

    try {
      const limits = dataFileParseLimits(this.settings.dataFileMaxSizeMiB);
      const document = parseCsv(source, this.file?.path ?? '', limits);
      const fields = columnNames(document.columns);
      const records = document.rows.slice();
      const results = records.map((values, index) => ({
        _vq_row_id: index, ...Object.fromEntries(fields.map((field, i) => [field, values[i]])),
      }));

      if (!results.length) {
        this.table.createEl('p', { text: 'No records.' });
        this.table.createEl('pre', { text: source });

        return;
      }

      SlickGridRenderer.render({
        app: this.app, container: this.table, settings: this.settings, results, dataFileColumns: fields,
        parsed: { query: '', output: { kind: 'table', options: { filters: 'true' } } },
        openFile: createOpenFileHandler(this.app, this.file?.path ?? ''),
        editing: {
          mode: 'realtime', fields, direct: true,
          save: ([{ row }]) => {
            const index = Number(row._vq_row_id);
            const next = records.slice();

            next[index] = fields.map(field => String(row[field]));
            this.applyPreviewEdit(serializeCsv(document, next, limits));
            records[index] = next[index];
          },
        },
      });
    } catch (error) {
      BaseRenderer.renderError(this.table, { title: 'CSV error', message: getErrorMessage(error) });
      this.addEditSourceButton(this.table);
    }
  }
}
