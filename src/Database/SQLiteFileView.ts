import { actionGroup } from 'obsidian-file-view/actions';
import { FileLoad, type AcceptsExtension } from 'obsidian-file-view/pane';
import { FileView, Notice, type TFile, type WorkspaceLeaf } from 'obsidian';
import { getPluginDir, type VaultQuerySettings } from '../Settings/Settings';
import { BaseRenderer } from '../Renderers/BaseRenderer';
import { SlickGridRenderer } from '../Renderers/SlickGridRenderer';
import { copyToClipboard } from '../Export/ExportTargets';
import { FilePreview } from '../Tabular/FilePreview';
import { createOpenFileHandler } from '../CodeBlockProcessors/ProcessorUtils';
import { getErrorMessage } from '../utils/ErrorMessages';
import { readDatabasePreview } from './AttachedDatabaseFiles';
import { assertSQLiteHeader, type BrowserTable } from './InspectDatabase';
import { loadWasmBinary } from './WasmLoader';
import { attachmentBlock, columnConstraints, markdownSchema, previewQuery, type PageRequest, type PreviewRequest, type PreviewResponse } from './DatabasePreview';
import createPreviewWorker from './preview.worker';

export class SQLiteFileView extends FileView {
  static readonly type = 'vaultquery-sqlite-browser';
  static readonly extensions = ['sqlite', 'sqlite3', 'db'];
  private readonly snapshotLoad: FileLoad;
  private worker?: Worker;
  private timer?: number;
  private readonly caption: HTMLElement;
  private readonly grid: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly objects: HTMLElement;
  private selected?: BrowserTable;
  private dataMode = false;
  private rows?: FilePreview;
  private pending?: { rows: FilePreview; request: PageRequest };

  constructor(leaf: WorkspaceLeaf, private readonly settings: VaultQuerySettings, override readonly canAcceptExtension: AcceptsExtension) {
    super(leaf);
    this.contentEl.addClass('vq-file-view', 'ofv-view');
    this.bar = this.contentEl.createDiv('ofv-toolbar vq-file-bar');
    const body = this.contentEl.createDiv('vq-db-body');

    this.objects = body.createDiv('vq-db-objects');
    const panel = body.createDiv('vq-db-panel');

    this.caption = panel.createDiv('vq-db-caption');
    this.grid = panel.createDiv('vq-db-grid');
    this.snapshotLoad = new FileLoad(this, {
      title: 'Reload database',
      load: (file, signal) => this.loadSnapshot(file, signal),
      reset: () => this.reset(),
      error: error => this.showError(getErrorMessage(error)),
    });
  }

  getViewType(): string { return SQLiteFileView.type; }

  async onLoadFile(file: TFile): Promise<void> {
    await super.onLoadFile(file);

    await this.snapshotLoad.open(file);
  }

  async onUnloadFile(file: TFile): Promise<void> {
    this.snapshotLoad.clear();

    await super.onUnloadFile(file);
  }

  private reset(): void {
    window.clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = undefined;
    this.pending = undefined;
    this.rows = undefined;
    this.selected = undefined;
    this.dataMode = false;
    this.caption.empty();
    this.bar.empty();
    this.objects.empty();
    SlickGridRenderer.cleanupContainer(this.grid);
  }

  private fail(message: string): void {
    this.snapshotLoad.clear();
    this.showError(message);
  }

  private showError(message: string): void {
    BaseRenderer.renderError(this.grid, { title: 'SQLite preview unavailable', message });
  }

  private async loadSnapshot(file: TFile, signal: AbortSignal): Promise<void> {
    this.grid.setText('Reading database...');

    const { data } = await readDatabasePreview(this.app, file, this.settings);

    if (signal.aborted) return;
    assertSQLiteHeader(data);
    const { adapter, configDir } = this.app.vault;
    const { wasmBinary } = await loadWasmBinary(adapter, getPluginDir(configDir), this.settings.wasm);

    if (signal.aborted) return;
    const worker = this.worker = createPreviewWorker();

    worker.onerror = event => {
      if (!signal.aborted) this.fail(event.message || 'Database worker failed.');
    };

    worker.onmessage = (event: MessageEvent<PreviewResponse>) => {
      if (!signal.aborted) this.receive(event.data, file);
    };

    this.send({ data, wasmBinary }, [data, wasmBinary]);
  }

  private send(request: PreviewRequest, transfer: Transferable[] = []): void {
    this.timer = window.setTimeout(() => this.fail('Inspection timed out. Reload to try again.'), 30000);
    this.worker?.postMessage(request, transfer);
  }

  private requestPage(): void {
    if (this.pending || !this.rows) return;
    const request = this.rows.next();

    if (!request) return;
    this.pending = { rows: this.rows, request };
    this.send(request);
  }

  private receive(response: PreviewResponse, file: TFile): void {
    window.clearTimeout(this.timer);

    if ('schema' in response) {
      this.showObjects(response.schema, file);

      return;
    }

    const pending = this.pending;

    if (!pending) {
      if ('error' in response) this.fail(response.error);

      return;
    }

    if (pending.rows === this.rows && this.rows.current(pending.request)) {
      if ('error' in response) {
        this.rows = undefined;
        SlickGridRenderer.cleanupContainer(this.grid);
        this.caption.empty();
        BaseRenderer.renderError(this.grid, { title: 'Could not load rows', message: response.error });
      }
      else this.rows.accept(pending.request, response);
    }

    this.pending = undefined;
    this.requestPage();
  }

  private copy(group: HTMLElement, label: string, value: (table: BrowserTable) => string): void {
    group.createEl('button', { text: label, attr: { type: 'button' } }).onclick = () => {
      if (!this.selected) return;
      void copyToClipboard(value(this.selected)).then(() => new Notice('Copied to clipboard.')).catch(() => new Notice('Clipboard unavailable.'));
    };
  }

  private showObjects(schema: BrowserTable[], file: TFile): void {
    this.grid.empty();

    if (!schema.length) {
      this.grid.setText('No user tables or views.');

      return;
    }

    for (const mode of ['Schema', 'Data']) {
      const button = this.bar.createEl('button', { text: mode, cls: 'vq-db-mode' });

      button.onclick = () => { this.dataMode = mode === 'Data'; this.display(); };
    }

    const actions = actionGroup(this.bar);

    this.copy(actions, 'Copy query', table => previewQuery(file.path, table.name));
    this.copy(actions, 'Copy schema', table => markdownSchema([table]));
    this.copy(actions, 'Copy all schemas', () => markdownSchema(schema));
    this.copy(actions, 'Copy attachment block', () => attachmentBlock(file.path));

    for (const type of ['table', 'view']) {
      const tables = schema.filter(item => item.type === type);

      if (!tables.length) continue;
      this.objects.createDiv({ cls: 'vq-db-caption', text: type === 'table' ? 'Tables' : 'Views' });

      for (const table of tables) {
        const button = this.objects.createEl('button', { text: table.name });

        if (!this.selected) this.selected = table;
        button.onclick = () => { this.selected = table; this.display(); };
      }
    }

    this.display();
  }

  private display(): void {
    const table = this.selected;

    if (!table) return;
    this.caption.empty();
    this.bar.querySelectorAll('.vq-db-mode').forEach((button, i) => button.setAttribute('aria-pressed', String(this.dataMode === (i === 1))));
    this.objects.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.textContent === table.name)));
    this.rows = undefined;
    SlickGridRenderer.cleanupContainer(this.grid);

    if (this.dataMode) {
      this.caption.setText('Loading rows...');
      this.rows = new FilePreview(table.name, table.columns.map(column => column.name), () => this.requestPage(), text => this.caption.setText(text));
      SlickGridRenderer.render({
        app: this.app, settings: this.settings, container: this.grid, results: [], dataFileColumns: this.rows.fields,
        parsed: { query: '', output: { kind: 'table', options: { filters: 'true' } } },
        openFile: createOpenFileHandler(this.app, this.file?.path ?? ''),
      }, this.rows);

      return;
    }

    const schema = this.grid.createDiv('vq-db-schema');

    schema.createEl('h3', { text: table.name });
    const columns = schema.createEl('table');
    const header = columns.createEl('thead').createEl('tr');

    for (const text of ['Column', 'Type', 'Constraints']) header.createEl('th', { text });
    const body = columns.createEl('tbody');

    for (const column of table.columns) {
      const row = body.createEl('tr');

      for (const text of [column.name, column.type, columnConstraints(column)]) row.createEl('td', { text });
    }

    if (table.indexes.length) schema.createEl('h4', { text: 'Indexes' });

    for (const index of table.indexes) {
      schema.createDiv({ text: index.name + ' (' + index.columns.join(', ') + ')' + (index.unique ? ' (unique)' : '') });
    }
  }
}
