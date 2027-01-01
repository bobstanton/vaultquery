import { logger as rootLogger } from '../utils/logger';
import type { ParsedQuery } from '../utils/QueryParsingUtils';
import type { VaultQuerySettings } from '../Settings/Settings';
import { parseBooleanOption } from '../utils/ConfigParsingUtils';
import { sqliteIdentifierKey } from '../utils/SqlIdentifierUtils';

const logger = rootLogger.scope('QueryRefresh');
const AUTO_REFRESH_DEBOUNCE_MS = 150;
const REFRESH_CONCURRENCY = 4;
const MAX_REFRESH_COOLDOWN_MS = 5_000;

export interface RefreshEntry {
  onRefresh: () => Promise<void>;
  autoRefresh?: boolean;
  sql?: string;
  smallResult?: boolean;
  visibleOnly?: boolean;
  missedTables?: Set<string> | 'all';
}

export type RefreshScopeResolver = (sql: string, tables: ReadonlySet<string>) => Promise<boolean>;

interface RefreshAllOptions {
  automatic?: boolean;
  tables?: Iterable<string>;
}

type PendingScope = Set<string> | 'all' | null;

function scopeKeys(tables: Iterable<string>): Set<string> {
  return new Set(Array.from(tables, sqliteIdentifierKey));
}

export function resolveAutoRefreshSetting(settings: VaultQuerySettings, parsed: ParsedQuery | undefined): boolean {
  return parseBooleanOption(parsed?.output?.options?.autorefresh) ?? settings.autoRefreshOnIndexChange;
}

export function registerQueryRefresh(context: { results?: readonly unknown[]; container: HTMLElement; onRefresh?: () => Promise<void>; settings: VaultQuerySettings; parsed?: ParsedQuery }): void {
  if (!context.onRefresh) return;

  QueryRefreshRegistry.register(context.container, {
    onRefresh: context.onRefresh,
    autoRefresh: resolveAutoRefreshSetting(context.settings, context.parsed),
    sql: context.parsed?.query,
    smallResult: context.results !== undefined && context.results.length <= 1,
  });
}

interface IndexSweep {
  tables: Set<string>;
  next: WeakMap<RefreshEntry, number>;
  deferred: Set<HTMLElement>;
}

export class QueryRefreshRegistry {
  private static entries = new Map<HTMLElement, RefreshEntry>();
  private static sweeps = new Set<IndexSweep>();
  private static autoRefreshTimeout: number | null = null;
  private static pendingScope: PendingScope = null;
  private static autoRefreshRunning = false;
  private static lastRefreshMs = 0;
  private static revision = 0;
  private static scopeResolver: RefreshScopeResolver | undefined;
  private static reattachWatches = new Map<HTMLElement, IntersectionObserver>();

  static setScopeResolver(resolver: RefreshScopeResolver): void {
    this.scopeResolver = resolver;
  }

  static clearScopeResolver(resolver: RefreshScopeResolver): void {
    if (this.scopeResolver === resolver) this.scopeResolver = undefined;
  }

  static hasEntries(): boolean {
    return this.entries.size > 0;
  }

  static register(container: HTMLElement, entry: RefreshEntry): void {
    this.stopReattachWatch(container);
    this.entries.set(container, entry);
  }

  static unregister(container: HTMLElement): void {
    for (const registered of Array.from(this.entries.keys())) {
      if (registered === container || container.contains(registered)) {
        this.stopReattachWatch(registered);
        this.entries.delete(registered);
        for (const sweep of this.sweeps) sweep.deferred.delete(registered);
      }
    }
  }

  static async refreshAll(options: RefreshAllOptions = {}): Promise<void> {
    if (!options.automatic) this.revision++;
    const refreshes: Array<() => Promise<void>> = [];
    const scope = options.tables === undefined ? undefined : scopeKeys(options.tables);

    const skipped: Array<{ sql?: string; reason: string }> = [];

    for (const [container, entry] of Array.from(this.entries.entries())) {
      if (!entry.autoRefresh) {
        skipped.push({ sql: entry.sql, reason: 'auto refresh off' });
        continue;
      }

      if (!container.isConnected || (entry.visibleOnly && !this.visible(container))) {
        entry.missedTables = scope === undefined || entry.missedTables === 'all' ? 'all'
          : new Set([...entry.missedTables ?? [], ...scope]);

        this.watchForReattach(container);
        skipped.push({ sql: entry.sql, reason: 'detached' });
        continue;
      }

      const missed = entry.missedTables;

      entry.missedTables = undefined;
      const pending = missed === 'all' ? undefined : scope && missed ? new Set([...scope, ...missed]) : missed ?? scope;

      if (pending && !await this.readsChangedTables(entry, pending)) {
        skipped.push({ sql: entry.sql, reason: 'reads none of the changed tables' });
        continue;
      }

      const sweep = options.automatic && pending && !entry.smallResult && this.sweeps.size && [...this.sweeps].find(candidate =>
        [...pending].every(table => candidate.tables.has(table)));

      if (!sweep || !pending) {
        refreshes.push(entry.onRefresh);
        continue;
      }

      if (performance.now() < (sweep.next.get(entry) ?? 0)) {
        sweep.deferred.add(container);
        continue;
      }

      sweep.deferred.delete(container);
      refreshes.push(async () => {
        const start = performance.now();

        await entry.onRefresh();
        const current = this.entries.get(container);
        const elapsed = performance.now() - start;

        if (current && current.sql === entry.sql && elapsed > AUTO_REFRESH_DEBOUNCE_MS) {
          sweep.next.set(current, performance.now() + Math.min(MAX_REFRESH_COOLDOWN_MS, elapsed * 9));
        }
      });
    }

    if (skipped.length) logger.debug('Query refresh skipped blocks', { tables: scope ? [...scope] : 'all', skipped });

    let nextIndex = 0;

    const worker = async (): Promise<void> => {
      while (nextIndex < refreshes.length) {
        const refresh = refreshes[nextIndex++];

        try {
          await refresh();
        }
        catch (error) {
          logger.error('Query refresh failed', error);
        }
      }
    };

    const workerCount = Math.min(REFRESH_CONCURRENCY, refreshes.length);

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  static restoreOnReattach(container: HTMLElement): void {
    while (!this.entries.has(container) && container.parentElement) container = container.parentElement;
    const entry = this.entries.get(container);

    if (!entry) return;
    entry.missedTables = 'all';
    this.watchForReattach(container);
  }

  private static watchForReattach(container: HTMLElement): void {
    const Observer = container.ownerDocument?.defaultView?.IntersectionObserver;

    if (!Observer || this.reattachWatches.has(container)) return;

    const observer = new Observer((records) => {
      if (records.some(record => record.isIntersecting)) void this.catchUp(container);
    });

    observer.observe(container);
    this.reattachWatches.set(container, observer);
  }

  private static stopReattachWatch(container: HTMLElement): void {
    this.reattachWatches.get(container)?.disconnect();
    this.reattachWatches.delete(container);
  }

  private static visible(container: HTMLElement): boolean {
    const rect = container.getBoundingClientRect();
    const win = container.ownerDocument.defaultView;

    return Boolean(win && rect.height && rect.bottom >= 0 && rect.top <= win.innerHeight);
  }

  private static async catchUp(container: HTMLElement): Promise<void> {
    this.stopReattachWatch(container);
    const entry = this.entries.get(container);
    const missed = entry?.missedTables;

    if (!entry || !missed || !container.isConnected) return;

    entry.missedTables = undefined;

    if (missed !== 'all' && !await this.readsChangedTables(entry, missed)) return;

    try {
      await entry.onRefresh();
    }
    catch (error) {
      logger.error('Query refresh failed', error);
    }
  }

  static async duringIndexSweep<T>(tables: string[], scan: Promise<T>): Promise<T> {
    const sweep: IndexSweep = { tables: scopeKeys(tables), next: new WeakMap(), deferred: new Set() };

    this.sweeps.add(sweep);

    try {
      return await scan;
    } finally {
      this.sweeps.delete(sweep);
      if (sweep.deferred.size) this.scheduleAutoRefresh(sweep.tables);
    }
  }

  static dataRevision(): number {
    return this.revision;
  }

  static scheduleAutoRefresh(tables?: Iterable<string>): void {
    this.revision++;

    if (tables === undefined) {
      this.pendingScope = 'all';
    }
    else if (this.pendingScope !== 'all') {
      const pending = this.pendingScope ?? new Set<string>();

      for (const table of tables) {
        pending.add(sqliteIdentifierKey(table));
      }

      this.pendingScope = pending;
    }

    if (this.autoRefreshTimeout !== null) {
      window.clearTimeout(this.autoRefreshTimeout);
    }

    this.autoRefreshTimeout = window.setTimeout(() => {
      this.autoRefreshTimeout = null;
      void this.drainScheduledAutoRefreshes();
    }, this.refreshDelay());
  }

  private static refreshDelay(): number {
    return Math.min(Math.max(AUTO_REFRESH_DEBOUNCE_MS, this.lastRefreshMs), MAX_REFRESH_COOLDOWN_MS);
  }

  private static async readsChangedTables(entry: RefreshEntry, scope: ReadonlySet<string>): Promise<boolean> {
    if (!entry.sql || !this.scopeResolver) {
      return true;
    }

    try {
      return await this.scopeResolver(entry.sql, scope);
    }
    catch (error) {
      logger.debug('Could not scope a query refresh; refreshing it', error);

      return true;
    }
  }

  private static async drainScheduledAutoRefreshes(): Promise<void> {
    if (this.autoRefreshRunning) return;

    this.autoRefreshRunning = true;

    try {
      while (this.pendingScope !== null) {
        const scope = this.pendingScope;

        this.pendingScope = null;
        const startedAt = performance.now();

        await this.refreshAll({ tables: scope === 'all' ? undefined : scope, automatic: true });
        this.lastRefreshMs = performance.now() - startedAt;

        if (this.pendingScope !== null && this.lastRefreshMs > AUTO_REFRESH_DEBOUNCE_MS) {
          await new Promise<void>(resolve => window.setTimeout(resolve, this.refreshDelay()));
        }
      }
    } finally {
      this.autoRefreshRunning = false;
    }
  }
}
