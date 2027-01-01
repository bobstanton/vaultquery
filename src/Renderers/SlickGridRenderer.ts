import { isRecord } from '../utils/TypeGuards';
import { INFO_MESSAGES } from '../utils/ErrorMessages';
import { Component, MarkdownRenderer } from 'obsidian';
import { csvGridColumnId, csvVisibleColumns } from '../Tabular/TabularPresentation';
import { ColAutosizeMode, Column, GridAutosizeColsMode, SlickAutoTooltips, SlickDataView, SlickGrid, SlickGroup, SlickGroupItemMetadataProvider, GridOption, WidthEvalMode } from 'slickgrid';
import type { ColumnSort, Formatter, GroupingComparerItem, GroupingFormatterItem, MultiColumnSort, SingleColumnSort } from 'slickgrid';
import { GridEditor } from './GridEditing';
import { BaseRenderer } from './BaseRenderer';
import { readGridConfig, needsDataView } from './GridConfig';
import type { GridConfig } from './GridConfig';
import { matchesFilters, treeFilterMatches, visibleCellText } from './GridFilter';
import { buildTree, cellText, firstPositions, GridConfigError, hiddenDescendants, valueKey } from './GridHierarchy';
import type { GridHierarchy, GridRow, GridTree } from './GridHierarchy';
import { GroupTotalsAggregator, totalsByColumn, totalsHtml } from './GridTotals';
import type { TotalCell } from './GridTotals';
import { buildSortKey, compareSortKeys, sortCollator } from './GridSorting';
import { markdownCellSource, markdownColumnsSignature, parseMarkdownColumns, shouldRenderMarkdownColumn } from './MarkdownCells';
import type { MarkdownColumnSelection } from './MarkdownCells';
import { QueryRefreshRegistry, registerQueryRefresh } from './QueryRefreshRegistry';
import { releaseFloatingButtons } from './OutputChrome';
import { getErrorMessage } from '../utils/ErrorMessages';
import { generateUniqueId, escapeHTML, hashString } from '../utils/StringUtils';
import { parseCssDimension } from '../utils/ConfigParsingUtils';
import { getColumnWidth } from './GridColumnWidths';
import { formatDisplayValue, formatUnknownValue } from '../utils/ResultFormatUtils';
import type { RenderContext } from './BaseRenderer';
import '../slickgrid-alpine-theme.css';
import { logger as rootLogger } from '../utils/logger';

declare const activeWindow: Window;

const logger = rootLogger.scope('SlickGrid');

function gridTarget(container: HTMLElement, event: Event): Element | null {
  const win = container.ownerDocument.defaultView;

  return win && event.target instanceof win.Element ? event.target : null;
}

export interface PagedRows {
  getLength(): number;
  getItem(index: number): GridRow;
  getItemMetadata(): null;
  mount(grid: SlickGrid): void;
  sort(columns: [string, boolean][]): void;
  filter(filters: Map<string, string>): void;
  dispose(): void;
}

interface GridRecord {
  pages?: PagedRows;
  editor?: GridEditor;
  resizePending?: boolean;
  id: string;
  container: HTMLElement;
  grid?: SlickGrid;
  observer?: IntersectionObserver;
  resizeObserver?: ResizeObserver;
  data: Record<string, unknown>[];
  columns: Column[];
  options: GridOption;
  openFile: RenderContext['openFile'];
  queryHash?: string;
  markdownColumns: string;
  disposed?: boolean;
  mountFailures?: number;
  detachedAt?: number;
  markdownComponent?: Component;
  fields: string[];
  config: GridConfig;
  configKey: string;
  view?: SlickDataView<GridRow>;
  groupProvider?: SlickGroupItemMetadataProvider;
  groupPositions: Map<string, number>;
  hidden?: Set<GridRow>;
  tree?: GridTree;
  collapsed: Set<string>;
  filters: Map<string, string>;
  treeMatches?: Set<GridRow>;
  footer: Map<string, TotalCell[]>;
  autosized: boolean;
  nextRowId: number;
}

const ROW_ID = '__vaultqueryRow';

interface GridHeightConfig {
  height?: string;
  minHeight?: string;
  maxHeight?: string;
}

export class SlickGridRenderer extends BaseRenderer {
  private static records = new Map<string, GridRecord>();
  private static readonly DETACHED_GRID_TTL_MS = 60000;
  private static resizeTimers = new Map<string, number>();
  private static restoreTimers = new Map<string, number>();
  private static columnWidthCache = new Map<string, Map<string, number>>();

  private static readonly COLUMN_WIDTH_CACHE_LIMIT = 200;
  private static readonly AUTOSIZE_MIN_FIT_WIDTH = 120;
  private static readonly AUTOSIZE_MAX_WIDTH = 480;
  private static readonly AUTOSIZE_SAMPLE_ROWS = 200;

  private static saveColumnWidths(queryHash: string, columns: Column[]): void {
    const widths = new Map<string, number>();

    for (const col of columns) {
      if (col.width) {
        widths.set(String(col.id), col.width);
      }
    }

    // Refresh insertion order so eviction below is least-recently-saved.
    this.columnWidthCache.delete(queryHash);
    this.columnWidthCache.set(queryHash, widths);

    while (this.columnWidthCache.size > this.COLUMN_WIDTH_CACHE_LIMIT) {
      const oldestKey = this.columnWidthCache.keys().next().value;

      if (oldestKey === undefined) break;
      this.columnWidthCache.delete(oldestKey);
    }
  }

  private static getSavedColumnWidth(queryHash: string, columnId: string): number | undefined {
    const widths = this.columnWidthCache.get(queryHash);

    return widths?.get(columnId);
  }

  static editorFor(container: HTMLElement): GridEditor | undefined {
    for (const record of this.records.values()) {
      if (record.container.parentElement === container) return record.editor;
    }

    return undefined;
  }

  static render(context: RenderContext, pages?: PagedRows): void {
    const { results, container } = context;

    if (!pages && results.length === 0 && !context.editing?.insert) {
      this.cleanupContainer(container);
      registerQueryRefresh(context);
      container.createDiv({ cls: 'vaultquery-empty', text: INFO_MESSAGES.NO_RESULTS });

      return;
    }

    const queryHash = context.parsed?.query ? hashString(context.parsed.query) : undefined;
    const fields = pages ? [...context.dataFileColumns ?? []] : results.length ? csvVisibleColumns(results[0], context.dataFileColumns) : context.editing?.columns ?? [];
    const markdownColumns = parseMarkdownColumns(context.parsed.output?.options, fields);
    const markdownColumnsKey = markdownColumnsSignature(markdownColumns);
    let config: GridConfig;
    let tree: GridTree | undefined;

    try {
      config = readGridConfig(context.parsed.output?.options, fields, Boolean(context.dataFileColumns));
      if (config.hierarchy?.kind === 'tree') tree = buildTree(results, config.hierarchy.id, config.hierarchy.parent);
    }
    catch (error) {
      if (!(error instanceof GridConfigError)) throw error;
      this.cleanupContainer(container);
      registerQueryRefresh(context);
      BaseRenderer.renderError(container, { title: 'Grid config', message: error.message });

      return;
    }

    const configKey = JSON.stringify([config, context.comparisons && [...context.comparisons], context.editingUnavailable, context.editing?.mode, context.editing?.fields, Boolean(context.editing?.insert)]);
    const columnIds = config.shown.map(field => context.dataFileColumns ? csvGridColumnId(field) : field);
    const existingRecord = pages ? undefined : this.findCompatibleRecord(container, columnIds, queryHash);

    if (existingRecord?.grid && existingRecord.markdownColumns === markdownColumnsKey && existingRecord.configKey === configKey) {
      registerQueryRefresh(context);
      const prepareStartedAt = performance.now();

      const restoreSelection = existingRecord.editor?.rememberSelection();

      if (context.editing && existingRecord.editor) existingRecord.editor.editing = context.editing;
      existingRecord.data = context.editing ? results.map(row => ({ ...row })) : this.prepareData(results);
      existingRecord.fields = fields;
      existingRecord.tree = tree;
      existingRecord.groupPositions = this.groupPositions(existingRecord.data, config.hierarchy);
      existingRecord.openFile = context.openFile;
      context.readResults = () => existingRecord.data;
      context.readColumns = () => existingRecord.fields;
      const prepareMs = performance.now() - prepareStartedAt;
      const updateStartedAt = performance.now();
      const activeSort = existingRecord.grid.getSortColumns();

      if (activeSort.length && this.sortRows(existingRecord.data, activeSort)) existingRecord.tree = undefined;
      this.showRows(existingRecord);
      restoreSelection?.();

      logger.debug(`SlickGrid updated in place ${existingRecord.id}: rows=${existingRecord.data.length}, columns=${existingRecord.columns.length}, prepareMs=${Math.round(prepareMs)}, updateMs=${Math.round(performance.now() - updateStartedAt)}`);

      return;
    }

    this.cleanupContainer(container);
    this.sweepDetachedRecords();
    registerQueryRefresh(context);

    const gridContainer: HTMLElement = container.createDiv({ cls: 'vaultquery-data-grid' });

    gridContainer.toggleClass('vaultquery-grid-extra-rows', config.filters || config.totals.length > 0);
    gridContainer.toggleClass('vaultquery-grid-pinned', config.pin.length > 0);

    this.applyHeightConfig(gridContainer, this.parseHeightConfig(context.parsed.output?.options));
    const gridId = generateUniqueId('data-grid');

    gridContainer.id = gridId;
    gridContainer.tabIndex = -1;

    const prepareStartedAt = performance.now();
    const markdownComponent = new Component();

    markdownComponent.load();
    const columns = this.createColumns(config, context, markdownColumns, markdownComponent, queryHash);
    const data = context.editing && !context.editing.direct ? results.map(row => ({ ...row })) : this.prepareData(results);
    const preferredTotalWidth = columns.reduce((sum, col) => sum + (col.width || col.minWidth || 120), 0);
    const currentContainerWidth = gridContainer.offsetWidth || 800;
    const shouldAllowScroll = preferredTotalWidth > currentContainerWidth;
    const options = this.createGridOptions(shouldAllowScroll, columns, config);
    const prepareMs = performance.now() - prepareStartedAt;

    const record: GridRecord = {
      pages,
      id: gridId,
      container: gridContainer,
      data,
      columns,
      options,
      openFile: context.openFile,
      queryHash,
      markdownColumns: markdownColumnsKey,
      markdownComponent,
      fields,
      config,
      configKey,
      tree,
      groupPositions: this.groupPositions(data, config.hierarchy),
      collapsed: new Set(),
      filters: new Map(),
      footer: new Map(),
      autosized: Boolean(pages),
      nextRowId: 0,
    };

    if (context.editing) record.editor = new GridEditor(context.app, context.editing, container, columns, options, context.onRefresh);
    if (context.editingUnavailable) BaseRenderer.renderError(container, { title: 'Editing unavailable', message: context.editingUnavailable });
    const listeners = new AbortController();

    markdownComponent.register(() => listeners.abort());
    this.setupHorizontalScroll(gridContainer, listeners.signal);
    gridContainer.addEventListener('mouseover', event => {
      const link = gridTarget(gridContainer, event)?.closest<HTMLElement>('.slick-path-link');

      if (link?.dataset.path) record.openFile.hover?.(link.dataset.path, event, link);
    }, { signal: listeners.signal });
    if (!pages) this.createView(record);
    this.records.set(gridId, record);
    context.readResults = () => record.data;
    context.readColumns = () => record.fields;
    logger.debug(`SlickGrid prepared ${gridId}: rows=${data.length}, columns=${columns.length}, prepareMs=${Math.round(prepareMs)}`);
    this.attachContainerObservers(record);
    this.scheduleGridEnsure(record, 'initial render');
  }

  private static findCompatibleRecord(container: HTMLElement, expectedColumnIds: readonly string[], queryHash: string | undefined): GridRecord | undefined {
    for (const record of this.records.values()) {
      if (record.pages || record.disposed || record.queryHash !== queryHash || record.container.parentElement !== container) continue;
      const existingColumns = record.columns.map(column => String(column.id));

      if (existingColumns.length === expectedColumnIds.length && existingColumns.every((column, index) => column === expectedColumnIds[index])) {
        return record;
      }
    }

    return undefined;
  }

  private static refreshGrid(record: GridRecord, resetColumns = false): void {
    if (this.records.get(record.id) !== record || !record.grid || !record.container.isConnected) {
      return;
    }

    if (record.editor?.deferResize()) {
      record.resizePending = true;

      return;
    }

    record.resizePending = false;

    try {
      if (!record.autosized) this.autosizeColumns(record, record.grid);
      if (resetColumns) record.grid.setColumns(record.columns);
      record.grid.resizeCanvas();
      record.grid.invalidateAllRows();
      record.grid.render();
    }
    catch (error) {
      if (this.records.get(record.id) === record && record.container.isConnected) {
        logger.debug(`SlickGrid refresh failed; recreating grid ${record.id}: ${getErrorMessage(error)}`);
        this.mountGrid(record, 'refresh failure');
      }
    }
  }

  private static scheduleGridRefresh(record: GridRecord): void {
    if (this.records.get(record.id) !== record || record.disposed) {
      return;
    }

    const containerWindow = record.container.ownerDocument.defaultView || activeWindow;

    const existingTimer = this.resizeTimers.get(record.id);

    if (existingTimer !== undefined) {
      containerWindow.cancelAnimationFrame(existingTimer);
    }

    const rafId = containerWindow.requestAnimationFrame(() => {
      this.resizeTimers.delete(record.id);

      if (this.records.get(record.id) === record) {
        this.refreshGrid(record);
      }
    });

    this.resizeTimers.set(record.id, rafId);
  }

  private static scheduleGridEnsure(record: GridRecord, reason: string, delay = 0): void {
    if (this.records.get(record.id) !== record || record.disposed || this.restoreTimers.has(record.id)) {
      return;
    }

    const containerWindow = record.container.ownerDocument.defaultView || activeWindow;

    const timer = containerWindow.setTimeout(() => {
      this.restoreTimers.delete(record.id);
      this.ensureGridMounted(record, reason);
    }, delay);

    this.restoreTimers.set(record.id, timer);
  }

  private static ensureGridMounted(record: GridRecord, reason: string): void {
    if (this.records.get(record.id) !== record || record.disposed) {
      return;
    }

    if (!record.container.isConnected) {
      logger.debug(`SlickGrid ${record.id} container detached; holding mount until it reattaches (${reason})`);
      this.sweepDetachedRecords();

      return;
    }

    record.detachedAt = undefined;

    if (!record.grid) {
      this.mountGrid(record, reason);

      return;
    }

    if (this.hasUsableGridDimensions(record) && !this.hasUsableGridDom(record)) {
      this.mountGrid(record, reason);

      return;
    }

    this.refreshGrid(record);
  }

  private static mountGrid(record: GridRecord, reason: string): void {
    if (this.records.get(record.id) !== record || record.disposed || !record.container.isConnected) {
      return;
    }

    try {
      const mountStartedAt = performance.now();

      if (record.grid) {
        logger.debug(`Recreating SlickGrid ${record.id}: ${reason}`);
        this.destroyMountedGrid(record);
      }
      else {
        logger.debug(`Mounting SlickGrid ${record.id}: ${reason}`);
      }

      while (record.container.firstChild) {
        record.container.removeChild(record.container.firstChild);
      }

      const grid = new SlickGrid(record.container, record.pages ?? record.view ?? record.data, record.columns, record.options);

      record.grid = grid;
      grid.onHeaderRowCellRendered.subscribe((_e, args) => this.fillFilterCell(record, args.node, args.column));
      grid.onFooterRowCellRendered.subscribe((_e, args) => this.fillFooterCell(record, args.node, args.column));
      if (record.groupProvider) grid.registerPlugin(record.groupProvider);
      grid.registerPlugin(new SlickAutoTooltips({ enableForCells: true, enableForHeaderCells: true, maxToolTipLength: 1000 }));
      grid.init();
      record.pages?.mount(grid);

      if (record.editor) {
        record.editor.mount(grid);
        grid.onBeforeCellEditorDestroy.subscribe(() => {
          if (record.resizePending) this.scheduleGridRefresh(record);
        });
      }

      const { queryHash } = record;

      if (queryHash) {
        grid.onColumnsResized.subscribe(() => {
          const currentColumns = grid.getColumns();

          this.saveColumnWidths(queryHash, currentColumns);
        });
      }

      this.attachContainerObservers(record);
      this.setupEventHandlers(grid, record);
      logger.debug(`SlickGrid initialized ${record.id}: rows=${record.data.length}, columns=${record.columns.length}, mountMs=${Math.round(performance.now() - mountStartedAt)}`);

      // Single post-layout fixup: setColumns re-measures widths after layout
      // and fonts settle, and refreshGrid resizes the canvas.
      const containerWindow = record.container.ownerDocument.defaultView || activeWindow;

      containerWindow.setTimeout(() => {
        if (this.records.get(record.id) !== record || record.grid !== grid || !record.container.isConnected) {
          return;
        }

        this.refreshGrid(record, true);
      }, 50);
    }
    catch (error: unknown) {
      record.container.empty();

      BaseRenderer.renderError(record.container, {
        title: 'Grid Error',
        message: `SlickGrid rendering failed: ${getErrorMessage(error)}`
      });

      // Stop the observer-driven restore from retrying (and re-rendering this
      // error) forever when mounting fails deterministically.
      record.mountFailures = (record.mountFailures ?? 0) + 1;

      if (record.mountFailures >= 3) {
        logger.debug(`SlickGrid ${record.id} failed to mount ${record.mountFailures} times; giving up`);
        this.cleanupRecord(record);
      }
    }
  }

  private static attachContainerObservers(record: GridRecord): void {
    if (record.observer && record.resizeObserver) {
      return;
    }

    this.disconnectContainerObservers(record);

    const container = record.container;
    const containerWindow = container.ownerDocument.defaultView || activeWindow;

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && this.records.get(record.id) === record) {
          containerWindow.requestAnimationFrame(() => {
            if (this.records.get(record.id) === record) {
              this.ensureGridMounted(record, 'intersection');
            }
          });
        }
      }
    }, { threshold: 0, rootMargin: '100px' });

    observer.observe(container);
    record.observer = observer;

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;

        if (width > 0 && height > 0 && this.records.get(record.id) === record) {
          if (record.grid) {
            this.scheduleGridRefresh(record);
          }
          else {
            this.scheduleGridEnsure(record, 'resize');
          }
        }
      }
    });

    resizeObserver.observe(container);
    record.resizeObserver = resizeObserver;
  }

  private static disconnectContainerObservers(record: GridRecord): void {
    record.observer?.disconnect();
    record.resizeObserver?.disconnect();
    record.observer = undefined;
    record.resizeObserver = undefined;
  }

  private static hasUsableGridDimensions(record: GridRecord): boolean {
    return record.container.offsetWidth > 0 && record.container.offsetHeight > 0;
  }

  private static hasUsableGridDom(record: GridRecord): boolean {
    if (!record.data || record.data.length === 0) {
      return true;
    }

    return this.hasUsableGridElementDom(record.container);
  }

  private static hasUsableGridElementDom(container: HTMLElement): boolean {
    return container.querySelector('.slick-header-column') !== null
      && container.querySelector('.slick-viewport') !== null
      && container.querySelector('.grid-canvas') !== null;
  }

  private static clearTimers(gridId: string): void {
    const resizeTimer = this.resizeTimers.get(gridId);

    if (resizeTimer !== undefined) {
      window.cancelAnimationFrame(resizeTimer);
      this.resizeTimers.delete(gridId);
    }

    const restoreTimer = this.restoreTimers.get(gridId);

    if (restoreTimer !== undefined) {
      window.clearTimeout(restoreTimer);
      this.restoreTimers.delete(gridId);
    }
  }

  private static destroyMountedGrid(record: GridRecord): void {
    if (!record.grid) {
      return;
    }

    const grid = record.grid;

    record.grid = undefined;

    try {
      grid.destroy();
    }
    catch {
      // Ignore destruction errors during controlled cleanup/recreate.
    }
  }

  static cleanupContainer(container: HTMLElement): void {
    BaseRenderer.releaseSql(container);
    QueryRefreshRegistry.unregister(container);
    releaseFloatingButtons(container);

    for (const record of Array.from(this.records.values())) {
      if (container === record.container || container.contains(record.container)) {
        this.cleanupRecord(record);
      }
    }

    container.empty();
  }

  // Grid creation and detachment provide cleanup opportunities without a separate timer.
  private static sweepDetachedRecords(): void {
    const now = Date.now();

    for (const record of Array.from(this.records.values())) {
      if (record.pages || record.container.isConnected) {
        record.detachedAt = undefined;

        continue;
      }

      record.detachedAt ??= now;

      if (now - record.detachedAt >= this.DETACHED_GRID_TTL_MS) {
        logger.debug(`SlickGrid ${record.id} released after ${Math.round((now - record.detachedAt) / 1000)}s detached: rows=${record.data.length}`);
        const owner = record.container.parentElement;

        this.cleanupRecord(record);
        if (owner) QueryRefreshRegistry.restoreOnReattach(owner);
      }
    }
  }

  private static cleanupRecord(record: GridRecord): void {
    if (record.disposed) {
      return;
    }

    logger.debug(`Cleaning up SlickGrid ${record.id}`);
    record.disposed = true;
    this.clearTimers(record.id);
    this.disconnectContainerObservers(record);
    this.destroyMountedGrid(record);
    record.markdownComponent?.unload();
    this.records.delete(record.id);
    record.pages?.dispose();
    record.view?.destroy();
    record.view = undefined;
    record.tree = undefined;
    record.data = [];

    // A disposed grid should not keep a document-unique id, which outlives it in
    // the id map for as long as the view holds the element.
    record.container.removeAttribute('id');
  }

  private static createColumns(config: GridConfig, context: RenderContext, markdownColumns: MarkdownColumnSelection, markdownComponent: Component, queryHash?: string): Column[] {
    const { shown, widths, pin, alignment } = config;
    let pinnedIndex = 0;
    let unpinnedIndex = pin.length;

    return shown
      .map(key => {
        const comparison = context.comparisons?.get(key);
        const column: Column = {
          id: context.dataFileColumns ? csvGridColumnId(key) : key,
          name: context.dataFileColumns ? escapeHTML(key) : key,
          field: key,
          sortable: true,
          resizable: true,
          minWidth: 50,
          width: comparison ? 360 : context.dataFileColumns ? 150 : getColumnWidth(key)
        };

        if (widths[key] !== undefined) {
          column.width = widths[key];
          column.minWidth = Math.min(column.minWidth ?? widths[key], widths[key]);
        }

        if (queryHash) {
          const savedWidth = this.getSavedColumnWidth(queryHash, String(column.id));

          if (savedWidth !== undefined) {
            column.width = savedWidth;
          }
        }

        if (comparison) {
          const variant = comparison.proposed ? 'proposed' : 'current';

          column.cssClass = `vaultquery-${variant}-column`;
          if (!context.dataFileColumns) column.formatter = (_row, _cell, value, _column, row: Record<string, unknown>) => this.formatComparisonCell(value, comparison.column, row, variant);
        }
        else if (shouldRenderMarkdownColumn(markdownColumns, key)) {
          if (key.toLowerCase() === 'content') column.cssClass = 'vaultquery-markdown-content-cell';
          column.asyncPostRender = this.createMarkdownCellPostRenderer(context, markdownComponent);
        }
        else if (!context.dataFileColumns && key === 'path') column.formatter = this.createPathFormatter();

        const align = alignment?.[pin.includes(key) ? pinnedIndex++ : unpinnedIndex++];

        if (align) {
          column.headerCssClass = `vaultquery-align-${align}`;
          column.cssClass = [column.cssClass, column.headerCssClass].filter(Boolean).join(' ');
        }

        return column;
      });
  }

  private static prepareData(results: Record<string, unknown>[]): Record<string, unknown>[] {
    return results.slice();
  }

  private static createGridOptions(allowHorizontalScroll: boolean, columns: readonly Column[], config: GridConfig): GridOption {
    const pinned = columns.filter(column => config.pin.includes(String(column.field))).map(column => String(column.id));

    return {
      explicitInitialization: true,
      showHeaderRow: config.filters,
      createFooterRow: config.totals.length > 0,
      showFooterRow: config.totals.length > 0,
      footerRowHeight: 32,
      ...(pinned.length ? { pinning: { columns: { left: pinned } } } : {}),
      enableCellNavigation: false,
      enableColumnReorder: false,
      enableMouseWheelScrollHandler: false,
      enableTextSelectionOnCells: true,
      headerRowHeight: 30,
      rowHeight: columns.some(column => column.field?.toLowerCase() === 'content' && column.asyncPostRender) ? 150 : 32,
      defaultColumnWidth: 120,
      defaultFormatter: (_row, _cell, value, column) => escapeHTML(cellText(value, String(column.field), config.preserveText)),
      forceFitColumns: !allowHorizontalScroll,
      syncColumnCellResize: true,
      enableAsyncPostRender: columns.some(column => column.asyncPostRender),
      asyncPostRenderDelay: 0,
      asyncEditorLoading: false,
      enableAddRow: false,
      editable: false,
    };
  }

  private static parseHeightConfig(options?: Record<string, unknown>): GridHeightConfig {
    const height = parseCssDimension(options?.height);
    const minHeight = parseCssDimension(options?.minheight);
    const maxHeight = parseCssDimension(options?.maxheight);

    return {
      height,
      minHeight: minHeight ?? height,
      maxHeight: maxHeight ?? height
    };
  }

  private static applyHeightConfig(gridContainer: HTMLElement, config: GridHeightConfig): void {
    if (config.height) {
      gridContainer.style.setProperty('--vaultquery-grid-height', config.height);
    }

    if (config.minHeight) {
      gridContainer.style.setProperty('--vaultquery-grid-min-height', config.minHeight);
    }

    if (config.maxHeight) {
      gridContainer.style.setProperty('--vaultquery-grid-max-height', config.maxHeight);
    }
  }

  private static createPathFormatter() {
    return (_row: number, _cell: number, value: unknown, _columnDef: Column, _dataContext: Record<string, unknown>) => {
      if (!value) return '';
      if (value instanceof Uint8Array) return escapeHTML(formatUnknownValue(value));
      const escapedPath = escapeHTML(formatUnknownValue(value));

      return `<a href="${escapedPath}" class="internal-link slick-path-link" data-path="${escapedPath}">${escapedPath}</a>`;
    };
  }

  private static createMarkdownCellPostRenderer(context: RenderContext, component: Component) {
    return (domCellNode: HTMLElement, _row: number, dataContext: Record<string, unknown>, columnDef: Column) => {
      if (domCellNode.classList.contains('editable')) return;
      const { app } = context;
      const sanitizedContent = markdownCellSource(dataContext[columnDef.field]);

      const treePrefix = domCellNode.querySelector(':scope > .vaultquery-tree-prefix');

      domCellNode.toggleClass('vaultquery-tree-markdown', Boolean(treePrefix && sanitizedContent));
      if (!sanitizedContent) return;

      domCellNode.empty();
      if (treePrefix) domCellNode.append(treePrefix);
      const container = domCellNode.createDiv({ cls: 'vaultquery-markdown-cell' });

      MarkdownRenderer.render(app, sanitizedContent, container, context.sourcePath ?? '', component)
        .catch(error => {
          logger.warn('Failed to render markdown cell', error);
        });
    };
  }

  private static formatComparisonCell(value: unknown, baseFieldName: string, dataContext: Record<string, unknown>, variant: 'current' | 'proposed'): string {
    const changedFieldName = `_${baseFieldName}_changed`;
    const formattedValue = formatDisplayValue(value, baseFieldName);
    const escapedValue = escapeHTML(formattedValue);
    const escapedTitle = escapeHTML(formattedValue);
    const isChanged = dataContext?.[changedFieldName] === true;

    if (!isChanged) {
      return `<span title="${escapedTitle}" class="vaultquery-comparison-cell">${escapedValue}</span>`;
    }

    const changedClass = variant === 'current'
      ? 'vaultquery-comparison-changed-current'
      : 'vaultquery-comparison-changed-proposed';

    return `<span title="${escapedTitle}" class="${changedClass}">${escapedValue}</span>`;
  }

  private static setupHorizontalScroll(container: HTMLElement, signal: AbortSignal): void {
    let drag: { id: number; x: number; y: number; left: number; scroller: HTMLElement } | undefined;

    container.addEventListener('pointerdown', event => {
      drag = undefined;
      if (event.pointerType !== 'touch' || !event.isPrimary || !gridTarget(container, event)?.closest('.slick-viewport')) return;
      const scroller = container.querySelector<HTMLElement>('.slick-docking-horizontal-scroller');

      if (scroller) drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: scroller.scrollLeft, scroller };
    }, { passive: true, signal });

    container.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = drag.x - event.clientX;

      if (Math.abs(dx) > Math.max(5, Math.abs(drag.y - event.clientY))) drag.scroller.scrollLeft = drag.left + dx;
    }, { passive: true, signal });

    const stopDrag = () => { drag = undefined; };

    container.addEventListener('pointerup', stopDrag, { signal });
    container.addEventListener('pointercancel', stopDrag, { signal });
    container.addEventListener('wheel', event => {
      const scroller = container.querySelector<HTMLElement>('.slick-docking-horizontal-scroller');

      if (!scroller || !event.deltaX || scroller.contains(event.targetNode)) return;
      scroller.scrollLeft += event.deltaX * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scroller.clientWidth : 1);
    }, { passive: true, signal });
  }

  private static setupEventHandlers(grid: SlickGrid, record: GridRecord): void {
    grid.onSort.subscribe((_e, args) => {
      const columns = this.getSortColumns(args);

      if (record.pages) {
        record.pages.sort(columns.map(column => [String(column.sortCol?.field), Boolean(column.sortAsc)]));

        return;
      }

      if (this.sortRows(record.data, columns)) {
        record.tree = undefined;
        this.showRows(record);
      }
    });

    grid.onClick.subscribe((e) => {
      const target = e.target;

      if (!target) return;

      if (target.classList.contains('slick-scrollbar') ||
        target.closest('.slick-header') ||
        target.classList.contains('slick-resizable-handle')) {
        return;
      }

      if (record.view && this.toggleHierarchyRow(record, grid, target, grid.getCellFromEvent(e)?.row)) {
        e.preventDefault();

        return;
      }

      if (target.classList.contains('slick-path-link')) {
        e.preventDefault();
        e.stopPropagation();
        const path = target.getAttribute('data-path');

        if (path) {
          record.openFile(path, e.getNativeEvent<MouseEvent>());
        }
      }
    });
  }

  private static sortRows(rows: Record<string, unknown>[], sortColumns: readonly ColumnSort[]): boolean {
    const columns: Array<{ field: string; asc: boolean }> = [];

    for (const sortColumn of sortColumns) {
      const field = this.getSortField(sortColumn);

      if (field !== null) {
        columns.push({ field, asc: !!sortColumn.sortAsc });
      }
    }

    if (columns.length === 0) {
      return false;
    }

    // Precompute sort keys once per cell (O(n) conversions) instead of parsing
    // numbers/dates inside the comparator (O(n log n) conversions per side).
    const collator = sortCollator();

    const indexedRows = rows.map((item, index) => ({
      item,
      index,
      keys: columns.map(column => buildSortKey(item[column.field])),
    }));

    indexedRows.sort((left, right) => {
      for (let columnIndex = 0; columnIndex < columns.length; columnIndex++) {
        const comparison = compareSortKeys(left.keys[columnIndex], right.keys[columnIndex], collator);

        if (comparison !== 0) {
          return columns[columnIndex].asc ? comparison : -comparison;
        }
      }

      return left.index - right.index;
    });

    for (let index = 0; index < indexedRows.length; index++) {
      rows[index] = indexedRows[index].item;
    }

    return true;
  }

  private static showRows(record: GridRecord): void {
    if (record.view) {
      this.refreshView(record);
    }
    else if (record.grid) {
      record.grid.setData(record.data, false);
      record.grid.updateRowCount();
    }

    record.grid?.invalidateAllRows();
    record.grid?.render();
    record.editor?.highlight();
  }

  private static groupPositions(rows: readonly GridRow[], hierarchy: GridHierarchy | undefined): Map<string, number> {
    return hierarchy?.kind === 'group' ? firstPositions(rows, hierarchy.columns) : new Map<string, number>();
  }

  private static createView(record: GridRecord): void {
    const { config } = record;
    const { hierarchy } = config;

    if (!needsDataView(config)) return;

    record.groupProvider = hierarchy?.kind === 'group'
      ? new SlickGroupItemMetadataProvider({ toggleCssClass: 'vaultquery-grid-toggle', groupFocusable: false, groupFormatter: (_row, _cell, _value, _column, group: SlickGroup) => this.groupRow(group) })
      : undefined;
    const view = new SlickDataView<GridRow>({ groupItemMetadataProvider: record.groupProvider ?? null });

    view.onRowCountChanged.subscribe(() => {
      record.editor?.updateInsertVisibility();
      record.grid?.updateRowCount();
      record.grid?.render();
    });

    view.onRowsChanged.subscribe((_e, args) => {
      record.grid?.invalidateRows(args.rows);
      record.grid?.render();
    });

    if (hierarchy?.kind === 'group') {
      const firstColumn = String(record.columns[0].field);

      record.container.addClass('vaultquery-grouped');
      record.container.style.setProperty('--vaultquery-group-levels', String(hierarchy.columns.length));
      const position = (item: GroupingComparerItem): number => item instanceof SlickGroup && typeof item.groupingKey === 'string' ? record.groupPositions.get(item.groupingKey) ?? 0 : 0;

      view.setGrouping(hierarchy.columns.map(column => ({
        getter: (row: GridRow) => valueKey(row[column]),
        formatter: (group: GroupingFormatterItem) => this.groupTitle(group, column, config.preserveText),
        comparer: (left: GroupingComparerItem, right: GroupingComparerItem) => position(left) - position(right),
        aggregators: config.totals.length ? [new GroupTotalsAggregator(config.totals, firstColumn, config.preserveText)] : [],
      })));

      for (const column of record.columns) {
        column.groupTotalsFormatter = (totals: { vaultquery?: Map<string, TotalCell[]> }) => totalsHtml(totals.vaultquery?.get(String(column.field)));
      }
    }

    if (hierarchy?.kind === 'tree') record.columns[0].formatter = this.treeFormatter(record, record.columns[0].formatter);
    view.setFilter(row => this.isRowShown(record, row));
    record.view = view;
    this.refreshView(record);
  }

  private static isRowShown(record: GridRecord, row: GridRow): boolean {
    if (record.config.hierarchy?.kind !== 'tree') return !record.filters.size || matchesFilters(row, record.filters, record.config.preserveText, record.editor?.fieldText);
    if (record.treeMatches && !record.treeMatches.has(row)) return false;

    return !record.hidden?.has(row);
  }

  private static refreshView(record: GridRecord): void {
    const { config: { hierarchy }, view } = record;

    if (!view) return;

    for (const row of record.data) {
      if (!Object.prototype.hasOwnProperty.call(row, ROW_ID)) Object.defineProperty(row, ROW_ID, { value: record.nextRowId++ });
    }

    if (hierarchy?.kind === 'tree') record.tree ??= buildTree(record.data, hierarchy.id, hierarchy.parent);
    if (record.tree) record.hidden = hiddenDescendants(record.tree, record.collapsed);
    this.matchTree(record);
    view.setItems(record.tree?.order ?? record.data, ROW_ID);
    this.updateFooter(record);
  }

  private static autosizeColumns(record: GridRecord, grid: SlickGrid): void {
    const available = record.container.clientWidth;

    if (available <= 0) return;
    record.autosized = true;
    const saved = record.queryHash ? this.columnWidthCache.get(record.queryHash) : undefined;
    const columns = grid.getColumns();
    const sample = record.data.slice(0, this.AUTOSIZE_SAMPLE_ROWS);
    const isSaved = (column: Column): boolean => saved?.has(String(column.id)) === true || record.config.widths[String(column.field)] !== undefined;

    for (const column of columns) {
      const field = String(column.field);
      const totals = (record.footer.get(field) ?? []).map(cell => `${cell.fn}  ${cell.value}`).join('    ');
      const values = sample.map(row => visibleCellText(row, field, record.config.preserveText, record.editor?.fieldText));

      column.autoSize = isSaved(column)
        ? { ...column.autoSize, autosizeMode: ColAutosizeMode.Locked }
        : { ...column.autoSize, autosizeMode: ColAutosizeMode.Content, widthEvalMode: WidthEvalMode.TextOnly, colValueArray: totals ? [...values, totals] : values,
          formatterOverride: (_row: number, _cell: number, value: unknown) => String(value), allowAddlPercent: 5 };
    }

    grid.setOptions({ forceFitColumns: false }, true, true);
    grid.autosizeColumns(GridAutosizeColsMode.IgnoreViewport, false);
    const indent = this.firstColumnIndent(record);
    const widths = columns.map((column, index) => (isSaved(column) ? column.width ?? 0 : Math.max((column.width ?? 0) + (index === 0 ? indent : 0), column.minWidth ?? 50)));
    const cap = this.shrinkCap(widths, available);

    columns.forEach((column, index) => {
      column.width = isSaved(column) ? widths[index] : Math.min(widths[index], cap ?? this.AUTOSIZE_MAX_WIDTH);
    });

    const total = columns.reduce((sum, column) => sum + (column.width ?? 0), 0);

    grid.setOptions({ forceFitColumns: total <= available }, true, true);
    record.columns = columns;
    logger.debug(`SlickGrid autosized ${record.id}: ${columns.map(column => `${String(column.field)}=${Math.round(column.width ?? 0)}`).join(', ')}, total=${Math.round(total)}, available=${available}`);
  }

  private static shrinkCap(widths: readonly number[], available: number): number | undefined {
    if (widths.reduce((sum, width) => sum + width, 0) <= available) return undefined;
    const sorted = [...widths].sort((left, right) => left - right);
    let used = 0;

    for (let index = 0; index < sorted.length; index++) {
      const cap = (available - used) / (sorted.length - index);

      if (cap <= sorted[index]) return cap >= this.AUTOSIZE_MIN_FIT_WIDTH ? Math.floor(cap) : undefined;
      used += sorted[index];
    }

    return undefined;
  }

  private static firstColumnIndent(record: GridRecord): number {
    const { hierarchy } = record.config;
    const step = 16;
    const toggle = 20;

    if (hierarchy?.kind === 'group') return (hierarchy.columns.length - 1) * step + toggle;
    if (hierarchy?.kind !== 'tree' || !record.tree) return 0;

    return Math.min(record.tree.maxDepth, 10) * step + toggle;
  }

  private static matchTree(record: GridRecord): void {
    record.treeMatches = record.tree && record.filters.size ? treeFilterMatches(record.tree, record.filters, record.config.preserveText) : undefined;
  }

  private static updateFooter(record: GridRecord): void {
    if (!record.config.totals.length) return;
    const include = record.filters.size ? (row: GridRow) => matchesFilters(row, record.filters, record.config.preserveText, record.editor?.fieldText) : undefined;

    record.footer = totalsByColumn(record.data, record.config.totals, String(record.columns[0].field), record.config.preserveText, include);

    for (const column of record.columns) {
      const node = record.grid?.getFooterRowColumn(column.id);

      if (node) this.fillFooterCell(record, node, column);
    }
  }

  private static fillFooterCell(record: GridRecord, node: HTMLElement, column: Column): void {
    node.empty();

    for (const cell of record.footer.get(String(column.field)) ?? []) {
      const total = node.createSpan({ cls: 'vaultquery-total' });

      total.createSpan({ cls: 'vaultquery-total-label', text: cell.fn });
      total.appendText(cell.value);
    }
  }

  private static fillFilterCell(record: GridRecord, node: HTMLElement, column: Column): void {
    node.empty();
    const input = node.createEl('input', { cls: 'vaultquery-grid-filter', type: 'search', attr: { 'aria-label': `Filter ${String(column.field)}`, placeholder: 'Filter' } });
    const field = String(column.field);

    input.value = record.filters.get(field) ?? '';
    input.addEventListener('input', () => {
      const text = input.value.trim().toLowerCase();

      if (text) record.filters.set(field, text);
      else record.filters.delete(field);
      this.applyFilters(record);
    });
  }

  private static applyFilters(record: GridRecord): void {
    if (record.pages) return record.pages.filter(record.filters);
    if (!record.view) return;
    this.matchTree(record);
    record.view.refresh();
    record.editor?.highlight();
    this.updateFooter(record);
    record.grid?.invalidateAllRows();
    record.grid?.render();
  }

  private static groupRow(group: SlickGroup): string {
    const state = group.collapsed ? 'is-collapsed' : 'is-expanded';

    return `<span class="vaultquery-grid-toggle ${state}" aria-expanded="${!group.collapsed}" style="margin-inline-start: ${group.level * 16}px"></span><span class="slick-group-title">${group.title ?? ''}</span>`;
  }

  private static groupTitle(group: GroupingFormatterItem, column: string, preserveText: boolean): string {
    const value = (group as GroupingFormatterItem & { rows?: GridRow[] }).rows?.[0]?.[column];
    const text = cellText(value, column, preserveText);
    const title = text ? escapeHTML(text) : '<span class="vaultquery-group-blank">(blank)</span>';

    return `${title}<span class="vaultquery-group-count">${group.count}</span>`;
  }

  private static treeFormatter(record: GridRecord, base: Formatter | undefined): Formatter {
    return (row, cell, value, column, item: GridRow, grid) => {
      const content = base ? base(row, cell, value, column, item, grid) : escapeHTML(cellText(value, String(column.field), record.config.preserveText));
      const node = record.tree?.nodes.get(item);

      if (!node || typeof content !== 'string') return content;
      const state = record.collapsed.has(node.key) ? 'is-collapsed' : 'is-expanded';
      const toggle = node.hasChildren ? `<span class="vaultquery-grid-toggle ${state}" aria-expanded="${state === 'is-expanded'}"></span>` : '<span class="vaultquery-tree-leaf"></span>';

      return `<span class="vaultquery-tree-prefix" style="--vaultquery-tree-depth: ${node.depth}">${toggle}</span>${content}`;
    };
  }

  private static toggleHierarchyRow(record: GridRecord, grid: SlickGrid, target: HTMLElement, row: number | undefined): boolean {
    if (row === undefined || !record.view) return false;
    const item = grid.getDataItem(row) as unknown;

    if (item instanceof SlickGroup) {
      if (item.collapsed) record.view.expandGroup(item.groupingKey);
      else record.view.collapseGroup(item.groupingKey);

      return true;
    }

    const node = isRecord(item) ? record.tree?.nodes.get(item) : undefined;

    if (!record.tree || !node?.hasChildren || !target.closest('.vaultquery-grid-toggle')) return false;
    if (!record.collapsed.delete(node.key)) record.collapsed.add(node.key);
    record.hidden = hiddenDescendants(record.tree, record.collapsed);
    record.view.refresh();
    grid.invalidateAllRows();
    grid.render();

    return true;
  }

  private static getSortColumns(args: SingleColumnSort | MultiColumnSort): ColumnSort[] {
    if (args.multiColumnSort === true) {
      return args.sortCols;
    }

    return [{
      columnId: args.columnId,
      sortAsc: args.sortAsc,
      sortCol: args.sortCol,
    }];
  }

  private static getSortField(sortColumn: ColumnSort): string | null {
    const field = sortColumn.sortCol?.field ?? sortColumn.columnId;

    return typeof field === 'string' || typeof field === 'number' ? String(field) : null;
  }

  static cleanup(): void {
    for (const record of Array.from(this.records.values())) {
      this.cleanupRecord(record);
    }

    this.resizeTimers.clear();
    this.restoreTimers.clear();
  }
}
