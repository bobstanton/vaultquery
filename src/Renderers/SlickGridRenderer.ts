import { isRecord } from '../utils/TypeGuards';
import { INFO_MESSAGES } from '../utils/ErrorMessages';
import { Component, MarkdownRenderer } from 'obsidian';
import { csvGridColumnId, csvVisibleColumns } from '../Tabular/TabularPresentation';
import { ColAutosizeMode, Column, GridAutosizeColsMode, SlickAutoTooltips, SlickDataView, SlickGrid, SlickGroup, SlickGroupItemMetadataProvider, GridOption, WidthEvalMode } from 'slickgrid';
import type { ColumnSort, Formatter, GroupingComparerItem, GroupingFormatterItem, MultiColumnSort, SingleColumnSort } from 'slickgrid';
import { BaseRenderer } from './BaseRenderer';
import { readGridConfig, needsDataView } from './GridConfig';
import type { GridConfig } from './GridConfig';
import { matchesFilters, treeFilterMatches } from './GridFilter';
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
import { DATE_COLUMN_FORMATTERS, formatDisplayValue, formatUnknownValue } from '../utils/ResultFormatUtils';
import type { RenderContext } from './BaseRenderer';
import '../slickgrid-alpine-theme.css';
import { logger as rootLogger } from '../utils/logger';

declare const activeWindow: Window;

const logger = rootLogger.scope('SlickGrid');

interface TrackedBodyResizeListener {
  target: EventTarget;
  type: string;
  listener: EventListenerOrEventListenerObject;
  options?: boolean | EventListenerOptions;
}

const slickGridBodyResizeEventTypes = new Set(['mousemove', 'mouseup', 'touchmove', 'touchend']);
const slickGridBodyResizeListenerNames = new Set(['resizingHandler', 'resizeEndHandler']);
const trackedSlickGridBodyResizeListeners: TrackedBodyResizeListener[] = [];

// Patch addEventListener to use passive listeners for scroll-blocking events
// registered inside VaultQuery grids. This eliminates "[Violation] Added
// non-passive event listener" warnings from SlickGrid without changing the
// behavior of listeners registered by Obsidian core or other plugins.
// The patch is reverted in SlickGridRenderer.cleanup() (plugin unload).
let originalAddEventListener: EventTarget['addEventListener'] | null = null;
let originalRemoveEventListener: EventTarget['removeEventListener'] | null = null;

function isInsideVaultQueryGrid(target: EventTarget): boolean {
  return target instanceof Element && target.closest('.vaultquery-data-grid') !== null;
}

function isInsidePinnedGrid(target: EventTarget): boolean {
  return target instanceof Element && target.closest('.vaultquery-grid-pinned') !== null;
}

function patchPassiveEventListeners(): void {
  if (originalAddEventListener) return;

  originalAddEventListener = Reflect.get(EventTarget.prototype, 'addEventListener');
  originalRemoveEventListener = Reflect.get(EventTarget.prototype, 'removeEventListener');
  const addEventListener = originalAddEventListener;
  const removeEventListener = originalRemoveEventListener;
  const passiveEvents = new Set(['touchstart', 'touchmove', 'wheel', 'mousewheel']);
  const wheelEvents = new Set(['wheel', 'mousewheel']);

  EventTarget.prototype.addEventListener = function(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
    if (passiveEvents.has(type) && isInsideVaultQueryGrid(this) && !(wheelEvents.has(type) && isInsidePinnedGrid(this))) {
      if (typeof options === 'boolean') {
        options = { capture: options, passive: true };
      }
      else if (typeof options === 'undefined') {
        options = { passive: true };
      }
      else if (typeof options === 'object' && options.passive === undefined) {
        options = { ...options, passive: true };
      }
    }

    if (listener && isSlickGridBodyResizeListener(this, type, listener)) {
      trackedSlickGridBodyResizeListeners.push({
        target: this,
        type,
        listener,
        options,
      });
    }

    return addEventListener.call(this, type, listener, options);
  };

  EventTarget.prototype.removeEventListener = function(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
    if (listener) {
      removeTrackedSlickGridBodyResizeListener(this, type, listener);
    }

    return removeEventListener.call(this, type, listener, options);
  };
}

function unpatchPassiveEventListeners(): void {
  if (!originalAddEventListener || !originalRemoveEventListener) return;

  EventTarget.prototype.addEventListener = originalAddEventListener;
  EventTarget.prototype.removeEventListener = originalRemoveEventListener;
  originalAddEventListener = null;
  originalRemoveEventListener = null;
  trackedSlickGridBodyResizeListeners.length = 0;
}

function isSlickGridBodyResizeListener(target: EventTarget, type: string, listener: EventListenerOrEventListenerObject): boolean {
  if (!slickGridBodyResizeEventTypes.has(type)) {
    return false;
  }

  if (!(target instanceof HTMLElement) || target.tagName !== 'BODY') {
    return false;
  }

  const listenerName = typeof listener === 'function'
    ? listener.name
    : listener.handleEvent.name;

  return slickGridBodyResizeListenerNames.has(listenerName);
}

function removeTrackedSlickGridBodyResizeListener(target: EventTarget, type: string, listener: EventListenerOrEventListenerObject): void {
  for (let index = trackedSlickGridBodyResizeListeners.length - 1; index >= 0; index--) {
    const tracked = trackedSlickGridBodyResizeListeners[index];

    if (tracked.target === target && tracked.type === type && tracked.listener === listener) {
      trackedSlickGridBodyResizeListeners.splice(index, 1);
    }
  }
}

interface GridRecord {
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

  static render(context: RenderContext): void {
    patchPassiveEventListeners();

    const { results, container } = context;

    if (results.length === 0) {
      this.cleanupContainer(container);
      registerQueryRefresh(context);
      container.createDiv({ cls: 'vaultquery-empty', text: INFO_MESSAGES.NO_RESULTS });

      return;
    }

    const queryHash = context.parsed?.query ? hashString(context.parsed.query) : undefined;
    const fields = csvVisibleColumns(results[0], context.dataFileColumns);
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

    const configKey = JSON.stringify(config);
    const columnIds = config.shown.map(field => context.dataFileColumns ? csvGridColumnId(field) : field);
    const existingRecord = this.findCompatibleRecord(container, columnIds, queryHash);

    if (existingRecord?.grid && existingRecord.markdownColumns === markdownColumnsKey && existingRecord.configKey === configKey) {
      registerQueryRefresh(context);
      const prepareStartedAt = performance.now();

      existingRecord.data = this.prepareData(results);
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
    const columns = this.createColumns(results[0], context, markdownColumns, markdownComponent, config.widths, queryHash).filter(column => config.shown.includes(String(column.field)));
    const data = this.prepareData(results);
    const preferredTotalWidth = columns.reduce((sum, col) => sum + (col.width || col.minWidth || 120), 0);
    const currentContainerWidth = gridContainer.offsetWidth || 800;
    const shouldAllowScroll = preferredTotalWidth > currentContainerWidth;
    const options = this.createGridOptions(shouldAllowScroll, columns, config);
    const prepareMs = performance.now() - prepareStartedAt;

    const record: GridRecord = {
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
      autosized: false,
      nextRowId: 0,
    };

    this.createView(record);
    this.records.set(gridId, record);
    context.readResults = () => record.data;
    context.readColumns = () => record.fields;
    logger.debug(`SlickGrid prepared ${gridId}: rows=${data.length}, columns=${columns.length}, prepareMs=${Math.round(prepareMs)}`);
    this.attachContainerObservers(record);
    this.scheduleGridEnsure(record, 'initial render');
  }

  private static findCompatibleRecord(container: HTMLElement, expectedColumnIds: readonly string[], queryHash: string | undefined): GridRecord | undefined {
    for (const record of this.records.values()) {
      if (record.disposed || record.queryHash !== queryHash || record.container.parentElement !== container) continue;
      const existingColumns = record.columns.map(column => String(column.id));

      if (existingColumns.length === expectedColumnIds.length && existingColumns.every((column, index) => column === expectedColumnIds[index])) {
        return record;
      }
    }

    return undefined;
  }

  private static refreshGrid(record: GridRecord): void {
    if (this.records.get(record.id) !== record || !record.grid || !record.container.isConnected) {
      return;
    }

    try {
      if (!record.autosized) this.autosizeColumns(record, record.grid);
      record.grid.resizeCanvas();
      record.grid.invalidateAllRows();
      record.grid.render();
    }
    catch (error) {
      if (this.records.get(record.id) === record && record.container.isConnected) {
        logger.debug(`SlickGrid refresh failed; recreating grid ${record.id}: ${getErrorMessage(error)}`);
        this.mountGrid(record, 'refresh failure', true);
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
      this.mountGrid(record, reason, false);

      return;
    }

    if (this.hasUsableGridDimensions(record) && !this.hasUsableGridDom(record)) {
      this.mountGrid(record, reason, true);

      return;
    }

    this.refreshGrid(record);
  }

  private static mountGrid(record: GridRecord, reason: string, forceRecreate: boolean): void {
    if (this.records.get(record.id) !== record || record.disposed || !record.container.isConnected) {
      return;
    }

    if (record.grid && !forceRecreate && this.hasUsableGridDom(record)) {
      this.refreshGrid(record);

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

      const grid = new SlickGrid(record.container, record.view ?? record.data, record.columns, record.options);

      record.grid = grid;
      grid.onHeaderRowCellRendered.subscribe((_e, args) => this.fillFilterCell(record, args.node, args.column));
      grid.onFooterRowCellRendered.subscribe((_e, args) => this.fillFooterCell(record, args.node, args.column));
      if (record.groupProvider) grid.registerPlugin(record.groupProvider);
      grid.registerPlugin(new SlickAutoTooltips({ enableForCells: true, enableForHeaderCells: true, maxToolTipLength: 1000 }));
      grid.init();

      const { queryHash } = record;

      if (queryHash) {
        grid.onColumnsResized.subscribe(() => {
          const currentColumns = grid.getColumns();

          this.saveColumnWidths(queryHash, currentColumns);
        });
      }

      this.attachContainerObservers(record);
      this.scrollSidewaysOnWheel(record.container);
      this.setupEventHandlers(grid, record);
      logger.debug(`SlickGrid initialized ${record.id}: rows=${record.data.length}, columns=${record.columns.length}, mountMs=${Math.round(performance.now() - mountStartedAt)}`);

      // Single post-layout fixup: setColumns re-measures widths after layout
      // and fonts settle, and refreshGrid resizes the canvas.
      const containerWindow = record.container.ownerDocument.defaultView || activeWindow;

      containerWindow.setTimeout(() => {
        if (this.records.get(record.id) !== record || record.grid !== grid || !record.container.isConnected) {
          return;
        }

        if (!record.autosized) this.autosizeColumns(record, grid);
        grid.setColumns(record.columns);
        this.refreshGrid(record);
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
      && container.querySelector('.grid-canvas') !== null
      && container.querySelector('.slick-row') !== null;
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

    this.cancelActiveColumnResize();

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
      if (record.container.isConnected) {
        record.detachedAt = undefined;

        continue;
      }

      record.detachedAt ??= now;

      if (now - record.detachedAt >= this.DETACHED_GRID_TTL_MS) {
        logger.debug(`SlickGrid ${record.id} released after ${Math.round((now - record.detachedAt) / 1000)}s detached: rows=${record.data.length}`);
        this.cleanupRecord(record);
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
    record.view?.destroy();
    record.view = undefined;
    record.tree = undefined;
    record.data = [];

    // A disposed grid should not keep a document-unique id, which outlives it in
    // the id map for as long as the view holds the element.
    record.container.removeAttribute('id');
  }

  private static createColumns(firstResult: Record<string, unknown>, context: RenderContext, markdownColumns: MarkdownColumnSelection, markdownComponent: Component, widths: Readonly<Record<string, number>>, queryHash?: string): Column[] {
    return csvVisibleColumns(firstResult, context.dataFileColumns)
      .map(key => {
        const column: Column = {
          id: context.dataFileColumns ? csvGridColumnId(key) : key,
          name: context.dataFileColumns ? escapeHTML(key) : key,
          field: key,
          sortable: true,
          resizable: true,
          ...(context.dataFileColumns ? { minWidth: 50, width: 150 } : this.getColumnConfig(key))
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

        if (key.includes('(current)')) {
          column.cssClass = 'vaultquery-current-column';
        }
        else if (key.includes('(proposed)')) {
          column.cssClass = 'vaultquery-proposed-column';
        }
        else if (shouldRenderMarkdownColumn(markdownColumns, key)
          && !column.formatter) {
          if (key.toLowerCase() === 'content') column.cssClass = 'vaultquery-markdown-content-cell';
          column.asyncPostRender = this.createMarkdownCellPostRenderer(context, markdownComponent);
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

  private static getColumnConfig(key: string): Partial<Column> {
    const config: Partial<Column> = {};

    const width = this.getColumnWidth(key);

    config.width = width;
    config.minWidth = 50;
    // No maxWidth - allow columns to be resized as large as needed

    const formatter = this.getColumnFormatter(key);

    if (formatter) {
      config.formatter = formatter;
    }

    return config;
  }

  private static getColumnWidth(key: string): number {
    if (DATE_COLUMN_FORMATTERS.has(key)) return 130;

    if (key.includes('(current)') || key.includes('(proposed)')) {
      return 360;
    }

    switch (key) {
      case 'id':
      case 'rowid':
      case 'row_index':
      case 'table_index':
      case 'level':
      case 'line_number':
      case 'array_index':
      case 'size':
        return 60;
      case 'completed':
        return 80;
      case 'priority':
      case 'value_type':
      case 'link_type':
        return 90;
      case 'key':
      case 'tag_name':
      case 'column_name':
      case 'table_name':
        return 120;
      case 'title':
      case 'link_text':
      case 'link_target':
        return 180;
      case 'path':
        return 220;
      case 'value':
      case 'task_text':
      case 'heading_text':
      case 'cell_value':
        return 250;
      case 'content':
        return 300;
      case 'tags':
        return 150;
      default:
        return 120;
    }
  }

  private static getColumnFormatter(key: string) {
    if (key.includes('(current)')) {
      return this.createCurrentFormatter();
    }

    if (key.includes('(proposed)')) {
      return this.createProposedFormatter();
    }

    if (key === 'path') return this.createPathFormatter();

    return null;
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

  private static createCurrentFormatter() {
    return (_row: number, _cell: number, value: unknown, columnDef: Column, dataContext: Record<string, unknown>) => {
      return this.formatComparisonCell(value, columnDef, dataContext, 'current');
    };
  }

  private static createProposedFormatter() {
    return (_row: number, _cell: number, value: unknown, columnDef: Column, dataContext: Record<string, unknown>) => {
      return this.formatComparisonCell(value, columnDef, dataContext, 'proposed');
    };
  }

  private static formatComparisonCell(value: unknown, columnDef: Column, dataContext: Record<string, unknown>, variant: 'current' | 'proposed'): string {
    const suffix = variant === 'current' ? ' (current)' : ' (proposed)';
    const columnName = typeof columnDef.name === 'string' ? columnDef.name : formatUnknownValue(columnDef.name);
    const baseFieldName = columnName.replace(suffix, '');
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

  private static scrollSidewaysOnWheel(container: HTMLElement): void {
    container.addEventListener('wheel', event => {
      const scroller = container.querySelector<HTMLElement>('.slick-docking-horizontal-scroller');

      if (!scroller || !event.deltaX || scroller.contains(event.targetNode)) return;
      scroller.scrollLeft += event.deltaX * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scroller.clientWidth : 1);
    }, { passive: true });
  }

  private static setupEventHandlers(grid: SlickGrid, record: GridRecord): void {
    grid.onSort.subscribe((_e, args) => {
      if (this.sortRows(record.data, this.getSortColumns(args))) {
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
          record.openFile(path);
        }
      }
    });

    this.setupMobileResizeHandlers(grid);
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
    if (record.config.hierarchy?.kind !== 'tree') return !record.filters.size || matchesFilters(row, record.filters, record.config.preserveText);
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
      const values = sample.map(row => cellText(row[field], field, record.config.preserveText));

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
    const include = record.filters.size ? (row: GridRow) => matchesFilters(row, record.filters, record.config.preserveText) : undefined;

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
    if (!record.view) return;
    this.matchTree(record);
    record.view.refresh();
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

  private static setupMobileResizeHandlers(grid: SlickGrid): void {
    const container = grid.getContainerNode();

    if (!container) return;

    const resizeHandles = Array.from(container.querySelectorAll<HTMLElement>('.slick-resizable-handle'));

    const touchHandler = (e: TouchEvent) => {
      e.stopPropagation();
    };

    for (const handle of resizeHandles) {
      handle.addEventListener('touchstart', touchHandler, { passive: false });
      handle.addEventListener('touchmove', touchHandler, { passive: false });
      handle.addEventListener('touchend', touchHandler, { passive: false });
    }
  }

  private static cancelActiveColumnResize(): void {
    for (const tracked of trackedSlickGridBodyResizeListeners.splice(0)) {
      tracked.target.removeEventListener(tracked.type, tracked.listener, tracked.options);
    }
  }

  static cleanup(): void {
    for (const record of Array.from(this.records.values())) {
      this.cleanupRecord(record);
    }

    this.resizeTimers.clear();
    this.restoreTimers.clear();
    unpatchPassiveEventListeners();
  }
}
