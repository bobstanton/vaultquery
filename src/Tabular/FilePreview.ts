import type { SlickGrid } from 'slickgrid';
import type { PageRequest, PageResponse } from '../Database/DatabasePreview';
import type { PagedRows } from '../Renderers/SlickGridRenderer';

export class FilePreview implements PagedRows {
  private grid?: SlickGrid;
  private readonly cache = new Map<number, Record<string, unknown>[]>();
  private readonly limit: number;
  private length?: number;
  private filters: PageRequest['filters'] = [];
  private order: PageRequest['sort'] = [];
  private timer?: number;

  constructor(private readonly table: string, readonly fields: string[], private readonly request: () => void, private readonly status: (text: string) => void) {
    this.limit = Math.max(8, Math.min(128, Math.floor(2048 / fields.length)));
  }

  mount(grid: SlickGrid): void {
    this.grid = grid;
    grid.onRendered.subscribe(() => this.request());
    this.request();
  }

  dispose(): void {
    window.clearTimeout(this.timer);
    this.grid = undefined;
    this.cache.clear();
  }

  getLength(): number { return this.length ?? 0; }
  getItemMetadata(): null { return null; }

  getItem(index: number): Record<string, unknown> {
    return this.cache.get(index - index % this.limit)?.[index % this.limit] ?? {};
  }

  sort(columns: PageRequest['sort']): void {
    this.order = columns;
    this.restart(0);
  }

  filter(filters: Map<string, string>): void {
    this.filters = [...filters];
    this.restart(150);
  }

  private restart(delay: number): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      this.request();
    }, delay);
    this.cache.clear();
    this.length = undefined;
    this.status('Loading rows...');
    this.grid?.setData(this, true);
    this.grid?.render();
  }

  next(): PageRequest | undefined {
    if (!this.grid || this.timer !== undefined || this.length === 0) return;
    const { top, bottom } = this.grid.getVisibleRange();
    const first = Math.floor(top / this.limit) * this.limit;
    const last = Math.max(first, Math.floor(bottom / this.limit) * this.limit);
    const wanted = [];

    for (let offset = first; offset <= last; offset += this.limit) wanted.push(offset);
    wanted.push(last + this.limit, first - this.limit);

    for (const offset of this.cache.keys()) {
      if (offset < first - this.limit || offset > last + this.limit) this.cache.delete(offset);
    }

    const offset = this.length === undefined ? 0 : wanted.find(start => start >= 0 && start < this.getLength() && !this.cache.has(start));

    if (offset === undefined) return;

    return { table: this.table, filters: this.filters, sort: this.order, offset, limit: this.limit, count: this.length === undefined };
  }

  current(request: PageRequest): boolean {
    return !!this.grid && request.filters === this.filters && request.sort === this.order;
  }

  accept(request: PageRequest, result: PageResponse): void {
    if (!this.grid || !this.current(request)) return;
    const rows = result.rows.map(values => Object.fromEntries(this.fields.map((field, i) => [field, values[i]])));

    this.cache.set(request.offset, rows);

    if (result.matched !== undefined && result.total !== undefined) {
      this.length = result.matched;
      const counts = this.filters.length ? this.length.toLocaleString() + ' of ' : '';

      this.status(this.table + ' - ' + counts + result.total.toLocaleString() + (result.total === 1 ? ' row' : ' rows'));
      this.grid.setData(this, true);
    } else {
      this.grid.invalidateRows(rows.map((_, i) => request.offset + i));
    }

    this.grid.render();
  }
}
