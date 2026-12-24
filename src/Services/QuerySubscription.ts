import type { IVaultQueryAPI, QueryResult } from '../VaultQueryAPI';
import { sqliteIdentifierKey } from '../utils/SqlIdentifierUtils';

export interface WatchQueryOptions {
  sourcePath?: string;
  onResults(rows: QueryResult[], signal: AbortSignal): void | Promise<void>;
  onError(error: unknown): void;
}

export interface QuerySubscription {
  refresh(): void;
  pause(): void;
  resume(): void;
  dispose(): void;
}

export function watchQuery(api: IVaultQueryAPI, sql: string, options: WatchQueryOptions, noteTables: readonly string[], current: () => IVaultQueryAPI): QuerySubscription {
  let active = api;
  let tables: Set<string> | undefined;
  let pending = false;
  let paused = false;
  let lost = false;
  let disposed = false;
  let timer: number | undefined;
  let running: AbortController | undefined;

  function schedule(delay = 150): void {
    if (disposed || lost) return;
    pending = true;
    running?.abort();
    window.clearTimeout(timer);
    if (!paused) timer = window.setTimeout(() => void run(), delay);
  }

  function changed(names?: readonly string[]): void {
    const dependencies = tables;

    if (!names?.length || !dependencies || names.some(name => dependencies.has(sqliteIdentifierKey(name)))) schedule();
  }

  async function run(): Promise<void> {
    timer = undefined;
    if (disposed || lost || paused || running || !pending) return;
    pending = false;
    running = new AbortController();
    const { signal } = running;

    try {
      await active.waitForIndexing(undefined, signal);
      if (signal.aborted) return;
      const resolved = await active.getQueryRelations(sql).catch(() => undefined);

      if (signal.aborted) return;
      tables = resolved?.complete ? new Set(resolved.relations.map(sqliteIdentifierKey)) : undefined;
      const rows = await active.query(sql, options.sourcePath);

      if (!signal.aborted) await options.onResults(rows, signal);
    } catch (error) {
      if (!signal.aborted) options.onError(error);
    } finally {
      running = undefined;
      if (pending && timer === undefined && !paused && !lost && !disposed) schedule(0);
    }
  }

  function stop(): void {
    window.clearTimeout(timer);
    timer = undefined;
    running?.abort();
  }

  const refs = [
    api.on('files-indexed', event => {
      if (options.sourcePath && event.paths.includes(options.sourcePath)) schedule();
      else changed(event.tables ?? (event.source === 'note' ? noteTables : undefined));
    }),
    api.on('file-removed', () => schedule()),
    api.on('vault-indexed', () => schedule()),
    api.on('index-sweep-complete', event => changed([event.table])),
    api.on('provider-tables-changed', event => changed(event.tables)),
    api.on('external-roots-changed', () => changed(['_vq_external_folders'])),
    api.on('database-lost', event => {
      lost = true;
      stop();
      options.onError(new Error(event.error));
    }),
    api.on('database-restored', () => {
      active = current();
      lost = false;
      tables = undefined;
      schedule(0);
    }),
  ];

  schedule(0);

  return {
    refresh: () => schedule(0),
    pause() {
      paused = true;
      if (running) pending = true;
      stop();
    },
    resume() {
      paused = false;
      if (pending) schedule(0);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      for (const ref of refs) api.off(ref);
    },
  };
}
