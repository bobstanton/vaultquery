import { ProviderForeignKeyError } from './ProviderForeignKeys';
import type { ProviderImage, ProviderStorageKey, ProviderStorage, StoredProviderDatabase } from './ProviderStorage';
import { jsonSourceName } from '../Tabular/JsonViews';
import { SerialQueue } from '../utils/SerialQueue';
import { sqliteIdentifierKey } from '../utils/SqlIdentifierUtils';
import { DataFileError } from '../Tabular/TabularTypes';
import { checkDataFileSize } from '../Tabular/TabularLimits';
import type { TabularParseLimits } from '../Tabular/TabularTypes';
import { getErrorMessage } from '../utils/ErrorMessages';
import type { ProviderTablesChangedEvent, ProviderRefreshDefinition, ProviderRefreshResult, ProviderTableSnapshot, ProviderTableDefinition, TableProviderStatus, VaultQueryTableProvider } from './TableProviderTypes';
import { SnapshotIndexError, sameSnapshotOwner, updatedSnapshot, snapshotTableDefinition, validateSnapshotTableName } from './ProviderSnapshotOperations';
import type { ProviderSnapshotOperations, ProviderSnapshotOwner, ProviderSnapshotRelocation, StoredProviderSnapshot } from './ProviderSnapshotOperations';
import { PROVIDER_WAIT_CEILING_MS, ProviderSnapshotUnavailableError } from './ProviderSnapshotUnavailableError';

type SnapshotPublisher = (tables: string[], relocations?: ProviderSnapshotRelocation[], snapshots?: readonly ProviderTableSnapshot[]) => Promise<void>;

export interface SnapshotRuntime {
  providerId: string;
  providerDisplayName: string;
  sourcePath: string;
  blockHash: string;
  definition: ProviderRefreshDefinition;
  storageKey?: ProviderStorageKey;
}

export interface SnapshotDatabase {
  withProviderSnapshots<T>(work: (operations: ProviderSnapshotOperations) => T): Promise<T>;
  createProviderImage?<T>(previous: Uint8Array | undefined, work: (operations: ProviderSnapshotOperations) => T): { result: T; bytes: Uint8Array };
  hasProviderSnapshots?(): Promise<boolean>;
}

const DIRTY_PATH_WAIT_MS = 10_000;

interface PreparedRuntime extends SnapshotRuntime {
  readonly key: string;
  readonly signature: string;
  readonly fingerprint: string;
}

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());

  if (Array.isArray(value)) {
    const copy = value.map(copyValue);

    Object.freeze(copy);

    return copy;
  }

  if (value && typeof value === 'object') {
    const prototype: unknown = Object.getPrototypeOf(value);

    if (prototype === Object.prototype || prototype === null) return copyRecord(value);
  }

  return value;
}

function copyRecord(value: object): Record<string, unknown> {
  const copy: Record<string, unknown> = {};

  if (Object.getPrototypeOf(value) === null) Object.setPrototypeOf(copy, null);

  for (const [name, child] of Object.entries(value)) {
    Object.defineProperty(copy, name, { value: copyValue(child), enumerable: true });
  }

  Object.freeze(copy);

  return copy;
}

function copyDefinition(definition: ProviderRefreshDefinition): ProviderRefreshDefinition {
  const copy: ProviderRefreshDefinition = { ...definition, request: copyRecord(definition.request) };

  if (definition.requestedTables) {
    const tables = [...definition.requestedTables];

    Object.freeze(tables);
    copy.requestedTables = tables;
  }

  Object.freeze(copy);

  return copy;
}

function prepareRuntime(runtime: SnapshotRuntime): PreparedRuntime {
  return Object.freeze({ ...runtime,
    definition: copyDefinition(runtime.definition),
    key: JSON.stringify([runtime.providerId, runtime.definition.id]),
    signature: JSON.stringify([runtime.sourcePath, runtime.blockHash, runtime.definition, runtime.storageKey]),
    fingerprint: runtime.storageKey?.fingerprint ?? JSON.stringify([runtime.providerId, runtime.definition.id, runtime.definition.requestedTables, runtime.definition.request,
      ...(runtime.providerId === 'vaultquery-remote-json' ? ['jsonb'] : [])]),
  });
}

const runtimeKey = (runtime: PreparedRuntime): string => runtime.key;
const runtimeSignature = (runtime: PreparedRuntime): string => runtime.signature;

const ownerFor = (runtime: PreparedRuntime, table: string): ProviderSnapshotOwner => ({ table,
  providerId: runtime.providerId, definitionId: runtime.definition.id, sourcePath: runtime.sourcePath,
  fingerprint: runtime.fingerprint,
});

export class ProviderSnapshotCoordinator {
  private definitions: PreparedRuntime[] = [];
  private readonly tableRuntimes = new Map<string, PreparedRuntime | null>();
  private readonly waitStarts = new Map<string, number>();
  private readonly preparedRuntimes = new WeakMap<SnapshotRuntime, PreparedRuntime>();
  private readonly runtimeSignatures = new Map<string, Set<string>>();
  private readonly saved = new Map<string, StoredProviderDatabase>();
  private stored = new Map<string, StoredProviderSnapshot>();
  private readonly unvalidatedNames = new Map<string, string>();
  private initializationError?: string;
  private restorationPending = false;
  private initialized?: SnapshotDatabase;
  private enabled = true;
  private disposed = false;
  private generation = 0;
  private readonly forced = new WeakSet<Promise<string[]>>();
  private readonly pending = new Map<string, Promise<string[]>>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly errors = new Map<string, string>();
  private readonly retries = new Map<string, { attempts: number; next: number }>();
  private registeredProviders?: Set<string>;
  private readonly dirtyPaths = new Map<string, number>();
  private readonly pathWaiters = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  private readonly pendingMoves = new Map<string, { path: string; indexed: boolean }>();
  private readonly schemaChanges = new Map<string, boolean>();
  private readonly queue = new SerialQueue();
  private readonly refreshQueue = new SerialQueue();
  private publisher: SnapshotPublisher = async () => {};
  private changed?: (event: ProviderTablesChangedEvent) => void;

  public constructor(private readonly database: () => SnapshotDatabase | undefined, private readonly limits: () => TabularParseLimits, private readonly staticNames: () => string[], readonly storage?: ProviderStorage) {
  }

  public setPublisher(publish: SnapshotPublisher): void { this.publisher = publish; }
  public setOnProviderTablesChanged(callback: (event: ProviderTablesChangedEvent) => void): void { this.changed = callback; }

  private async publish(records: readonly StoredProviderSnapshot[], ...args: [relocations?: ProviderSnapshotRelocation[], snapshots?: readonly ProviderTableSnapshot[]]): Promise<void> {
    await this.publisher(records.map(record => record.table), ...args);
    if (!this.changed) return;
    const events = new Map<string, ProviderTablesChangedEvent>();
    const moved = args[0]?.flatMap(move => [move.previous, move.current]) ?? [];

    for (const { providerId, definitionId, table } of [...records, ...moved]) {
      const key = JSON.stringify([providerId, definitionId]);
      const event = events.get(key) ?? { providerId, definitionId, tables: [] };

      if (!event.tables.includes(table)) event.tables.push(table);
      events.set(key, event);
    }

    for (const event of events.values()) this.changed(event);
  }
  public get hasDefinitions(): boolean { return this.definitions.length > 0 || this.stored.size > 0 || this.unvalidatedNames.size > 0; }
  public reservePersistedNames(names: string[]): void {
    for (const name of names) {
      this.unvalidatedNames.set(sqliteIdentifierKey(name), name);
    }

    if (names.length) this.restorationPending = true;
  }

  public finishDefinitionDiscovery(): void { this.restorationPending = false; }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;

    if (!enabled) {
      this.invalidate();
      this.settleAllPaths();
    }
  }

  public dispose(): void { this.disposed = true; this.invalidate(); this.pendingMoves.clear(); this.settleAllPaths(); }
  public waitForIdle(): Promise<void> { return this.queue.waitForIdle(this.refreshQueue); }

  public setRegisteredProviders(ids: string[]): void { this.registeredProviders = new Set(ids); }
  public sourcePaths(): string[] {
    return [...new Set([...this.definitions.map(runtime => runtime.sourcePath),
      ...[...this.stored.values()].map(record => record.sourcePath), ...[...this.pendingMoves.values()].map(move => move.path)])];
  }

  public renamePath(previous: string, current: string): void {
    if (previous === current || this.disposed) return;
    this.invalidatePath(previous);

    for (const [path, move] of this.pendingMoves) {
      if (move.path === previous) this.pendingMoves.set(path, { path: current, indexed: false });
    }

    this.pendingMoves.set(previous, { path: current, indexed: false });
  }

  public invalidatePath(path: string): void {
    const runtimes = this.definitions.filter(runtime => runtime.sourcePath === path);

    if (!runtimes.length) return;
    this.dirtyPaths.set(path, (this.dirtyPaths.get(path) ?? 0) + 1);

    for (const runtime of runtimes) {
      this.controllers.get(runtimeKey(runtime))?.abort();
      this.pending.delete(runtimeKey(runtime));
    }
  }

  public pathRevision(path: string): number | undefined { return this.dirtyPaths.get(path); }
  public confirmIndexedPath(path: string, revision: number | undefined): string[] {
    if (this.dirtyPaths.get(path) !== revision) return [];
    this.dirtyPaths.delete(path);
    this.settlePath(path);

    return this.definitions.filter(runtime => runtime.sourcePath === path).flatMap(runtime => runtime.definition.requestedTables ?? []);
  }

  private whenPathIndexed(path: string): Promise<void> {
    if (!this.dirtyPaths.has(path)) return Promise.resolve();
    let waiter = this.pathWaiters.get(path);

    if (!waiter) {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });

      waiter = { promise, resolve };
      this.pathWaiters.set(path, waiter);
    }

    return this.waitAtMost(waiter.promise, DIRTY_PATH_WAIT_MS);
  }

  private waitAtMost(operation: Promise<unknown>, ms: number): Promise<void> {
    let timer: number | undefined;
    const bound = new Promise<void>(done => { timer = window.setTimeout(done, ms); });

    return Promise.race([operation.then(() => {}), bound]).finally(() => window.clearTimeout(timer));
  }

  private settlePath(path: string): void {
    const waiter = this.pathWaiters.get(path);

    if (!waiter) return;
    this.pathWaiters.delete(path);
    waiter.resolve();
  }

  private settleAllPaths(): void {
    for (const path of [...this.pathWaiters.keys()]) this.settlePath(path);
  }

  private invalidate(): void {
    this.waitStarts.clear();
    this.generation++;
    this.pending.clear();

    for (const controller of this.controllers.values()) {
      controller.abort();
    }
  }

  public setDefinitions(inputs: SnapshotRuntime[]): void {
    const definitions = inputs.map(input => {
      const runtime = prepareRuntime(input);

      this.preparedRuntimes.set(input, runtime);
      this.preparedRuntimes.set(runtime, runtime);

      return runtime;
    });

    const signatures = new Map<string, Set<string>>();
    const counts = new Map<string, number>();

    for (const runtime of definitions) {
      const id = runtimeKey(runtime);

      const group = signatures.get(id) ?? new Set<string>();

      group.add(runtimeSignature(runtime));
      signatures.set(id, group);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }

    for (const id of new Set([...this.runtimeSignatures.keys(), ...signatures.keys()])) {
      const previous = this.runtimeSignatures.get(id);
      const next = signatures.get(id);

      if (!previous || !next || previous.size !== next.size || [...previous].some(value => !next.has(value))) {
        this.controllers.get(id)?.abort();
        this.pending.delete(id);
        this.errors.delete(id);
        this.retries.delete(id);
        this.waitStarts.delete(id);
      }
    }

    this.definitions = definitions;
    this.runtimeSignatures.clear();

    for (const [id, values] of signatures) {
      this.runtimeSignatures.set(id, values);
    }

    this.tableRuntimes.clear();

    for (const runtime of definitions) {
      for (const table of runtime.definition.requestedTables ?? []) {
        const tableKey = sqliteIdentifierKey(table);
        const ambiguous = this.tableRuntimes.has(tableKey) || counts.get(runtimeKey(runtime)) !== 1;

        this.tableRuntimes.set(tableKey, ambiguous ? null : runtime);
      }
    }
  }

  public names(): string[] {
    return [...new Set([...this.unvalidatedNames.values(), ...[...this.stored.values()].map(record => record.table)]
      .concat(this.definitions.flatMap(runtime => runtime.definition.requestedTables ?? [])))];
  }

  public owns(name: string): boolean {
    const tableKey = sqliteIdentifierKey(name);

    return this.tableRuntimes.has(tableKey) || this.stored.has(tableKey)
      || this.unvalidatedNames.has(tableKey);
  }

  private runtimeFor(name: string): PreparedRuntime | undefined { return this.tableRuntimes.get(sqliteIdentifierKey(name)) ?? undefined; }

  private isCurrent(runtime: PreparedRuntime, generation: number, controller?: AbortController): boolean {
    return !this.disposed && this.enabled && !controller?.signal.aborted && generation === this.generation
      && !this.dirtyPaths.has(runtime.sourcePath)
      && Boolean(this.runtimeSignatures.get(runtimeKey(runtime))?.has(runtimeSignature(runtime)));
  }

  public ready(name: string): StoredProviderSnapshot | undefined {
    if (!this.enabled || this.disposed || this.restorationPending || this.initializationError || this.initialized !== this.database()) return undefined;
    const runtime = this.runtimeFor(name);
    const record = this.stored.get(sqliteIdentifierKey(name));

    if (!runtime || !record || this.dirtyPaths.has(runtime.sourcePath) || this.pendingMoves.has(record.sourcePath)) return undefined;
    const owner = ownerFor(runtime, record.table);

    if (!sameSnapshotOwner(record, owner) || record.fingerprint !== owner.fingerprint) return undefined;
    this.waitStarts.delete(runtimeKey(runtime));

    return record;
  }

  public images(names: readonly string[], views?: ProviderImage['views']): ProviderImage[] {
    if (!this.saved.size) return [];
    const images = new Set<ProviderImage>();

    for (const name of names) {
      const table = jsonSourceName(name);
      const record = this.ready(table);
      const saved = this.saved.get(sqliteIdentifierKey(table));

      if (saved && record && saved.records.includes(record)) images.add(saved.image);
    }

    const result = [...images];

    if (result.length && views?.length) result[0] = { ...result[0], views };

    return result;
  }

  public usesSeparateStorage(table: string): boolean { return this.saved.has(sqliteIdentifierKey(table)); }

  private remember(storedDatabase: StoredProviderDatabase): void {
    for (const record of storedDatabase.records) {
      const name = sqliteIdentifierKey(record.table);

      this.saved.set(name, storedDatabase);
      this.stored.set(name, record);
    }
  }

  private async forget(storedDatabase: StoredProviderDatabase): Promise<void> {
    await this.storage?.remove(storedDatabase);

    for (const record of storedDatabase.records) {
      const name = sqliteIdentifierKey(record.table);

      this.saved.delete(name);
      this.stored.delete(name);
    }
  }

  public async clearProviderDiskStorage(): Promise<void> {
    await this.queue.enqueue(async () => {
      for (const runtime of this.definitions) {
        if (runtime.storageKey && !runtime.storageKey.memory) this.controllers.get(runtime.key)?.abort();
      }

      await this.storage?.clear();

      for (const runtime of this.definitions) {
        if (!runtime.storageKey || runtime.storageKey.memory) continue;
        this.errors.delete(runtime.key);
        this.retries.delete(runtime.key);
      }

      const changed: StoredProviderSnapshot[] = [];

      for (const [name, storedDatabase] of this.saved) {
        if (storedDatabase.key.memory) continue;
        const record = this.stored.get(name);

        this.saved.delete(name);
        this.stored.delete(name);
        if (record) changed.push(record);
      }

      if (changed.length) await this.publish(changed);
    });
  }

  public declaredTables(): ProviderTableDefinition[] {
    return this.names().flatMap(name => {
      const record = this.ready(name);

      return record ? [snapshotTableDefinition(record)] : [];
    });
  }

  public status(): TableProviderStatus[] {
    if (!this.enabled) return [];

    return this.definitions.flatMap(runtime => (runtime.definition.requestedTables ?? []).map(table => {
      const record = this.ready(table);
      const error = this.initializationError ?? this.errors.get(runtimeKey(runtime));

      return { providerId: runtime.providerId, displayName: runtime.providerDisplayName, tableName: table,
        ...(runtime.storageKey && {
          storage: runtime.storageKey.memory ? 'memory' as const : 'disk' as const,
          storageName: runtime.storageKey.memory ? undefined : runtime.storageKey.group,
          storageBytes: record && this.saved.get(sqliteIdentifierKey(table))?.image.size,
        }),
        definitionId: runtime.definition.id, rowCount: record?.rowCount ?? 0, dataAsOf: record?.asOf,
        lastRefreshAt: record?.validatedAt ?? record?.asOf, expiresAt: record?.expiresAt, active: Boolean(record),
        lastValidatedAt: record?.validatedAt ?? record?.asOf, snapshotRevision: record?.revision,
        schemaChanged: this.schemaChanges.get(sqliteIdentifierKey(table)),
        snapshotState: this.snapshotState(runtime, record, error),
        lastError: error ?? (this.runtimeFor(table) ? undefined : 'Duplicate provider definition or table name.') };
    }));
  }

  private snapshotState(runtime: PreparedRuntime, record: StoredProviderSnapshot | undefined, error: string | undefined): TableProviderStatus['snapshotState'] {
    if (this.pending.has(runtimeKey(runtime))) return 'refreshing';
    if (record) return error || record.expiresAt <= Date.now() ? 'stale' : 'ready';

    return error ? 'unavailable' : 'pending';
  }

  public async initialize(force = false): Promise<void> {
    if (force) { this.invalidate(); this.pendingMoves.clear(); }
    const operation = this.queue.enqueue(() => this.initializeNow(force));

    try {
      await operation; this.initializationError = undefined;
    }
    catch (error) {
      this.initializationError = getErrorMessage(error);

      throw error;
    }
  }

  private async initializeNow(force = false): Promise<void> {
    const database = this.database();

    if (!database) return;
    if (!this.enabled && database.hasProviderSnapshots && !await database.hasProviderSnapshots()) return;
    if (!force && this.initialized === database && !this.initializationError) return;
    if (this.initialized && this.initialized !== database) { this.invalidate(); this.pendingMoves.clear(); }

    const records = await database.withProviderSnapshots(operations => {
      const records = operations.list();

      if (force) operations.batch(() => {
        for (const record of records) operations.remove(record);
      });

      return records;
    });

    this.saved.clear();
    this.stored.clear();
    this.unvalidatedNames.clear();
    this.initialized = database;
    this.initializationError = undefined;

    if (force) {
      await this.publish(records);

      return;
    }

    for (const record of records) this.stored.set(sqliteIdentifierKey(record.table), record);

    for (const record of this.stored.values()) {
      try {
        this.checkSnapshotLimits(record.table, record.sourceBytes, record.columns.length, record.maxSnapshotBytes);
      }
      catch (error) {
        const removed = await database.withProviderSnapshots(operations => this.removeRelated(operations, record));

        await this.publish(removed);
        this.errors.set(JSON.stringify([record.providerId, record.definitionId]), getErrorMessage(error));
      }
    }
  }

  private removeRelated(operations: ProviderSnapshotOperations, record: StoredProviderSnapshot): StoredProviderSnapshot[] {
    const siblings = [...this.stored.values()].filter(item => item.providerId === record.providerId
      && item.definitionId === record.definitionId && item.sourcePath === record.sourcePath && item.fingerprint === record.fingerprint);
    const group = siblings.some(item => item.foreignKeys?.length) ? siblings : [record];
    const removed = operations.batch(() => group.filter(item => operations.remove(item)));

    for (const item of removed) this.stored.delete(sqliteIdentifierKey(item.table));

    return removed;
  }

  private checkSnapshotLimits(table: string, bytes: number, columns: number, maxSnapshotBytes?: number | null): void {
    const limits = this.limits();
    const maxFileBytes = maxSnapshotBytes === null ? Number.MAX_SAFE_INTEGER : maxSnapshotBytes ?? limits.maxFileBytes;

    if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes <= 0) {
      throw new DataFileError(table, 'limit', 'Snapshot size limit must be a positive whole number of bytes.');
    }

    checkDataFileSize(table, bytes, { ...limits, maxFileBytes });

    if (columns > limits.maxColumns) {
      throw new DataFileError(table, 'limit', 'Provider snapshot exceeds the SQLite column limit.');
    }
  }

  public needsPathReconciliation(path: string): boolean {
    if (this.initialized !== this.database() || !this.initialized || this.initializationError) return true;
    if (this.dirtyPaths.has(path) || this.pendingMoves.has(path)) return true;

    for (const move of this.pendingMoves.values()) {
      if (move.path === path) return true;
    }

    for (const record of this.stored.values()) {
      if (record.sourcePath === path) return true;
    }

    return this.definitions.some(runtime => runtime.sourcePath === path);
  }

  public async reconcile(path?: string, awaitingReplacement = false): Promise<void> {
    const pathRevision = path === undefined ? undefined : this.dirtyPaths.get(path);

    await this.queue.enqueue(() => this.reconcileNow(path, pathRevision, awaitingReplacement));
  }

  private async reconcileNow(path?: string, pathRevision?: number, awaitingReplacement = false): Promise<void> {
    if (!this.enabled) return;
    await this.initializeNow();

    if (path !== undefined) {
      if (this.dirtyPaths.get(path) !== pathRevision) return;
      this.dirtyPaths.delete(path);
      this.settlePath(path);
    }

    const database = this.database();

    if (!database || !this.enabled) return;
    const removed: StoredProviderSnapshot[] = [];
    const relocations: ProviderSnapshotRelocation[] = [];

    for (const [previousPath, move] of this.pendingMoves) {
      if (move.path === path && !awaitingReplacement) move.indexed = true;
      if (!move.indexed) continue;
      let waiting = false;

      for (const record of this.stored.values()) {
        if (record.sourcePath !== previousPath) continue;
        if (this.registeredProviders && !this.registeredProviders.has(record.providerId)) { waiting = true; continue; }
        if (this.tableRuntimes.get(sqliteIdentifierKey(record.table)) === null) { waiting = true; continue; }
        const runtime = this.runtimeFor(record.table);
        const owner = runtime ? ownerFor(runtime, record.table) : undefined;

        const unchanged = owner && owner.sourcePath === move.path && owner.fingerprint === record.fingerprint
          && sameSnapshotOwner({ ...record, sourcePath: move.path }, owner);

        const saved = this.saved.get(sqliteIdentifierKey(record.table));

        if (saved && unchanged && owner && this.storage) {
          const records = saved.records.map(item => ({ ...item, sourcePath: move.path }));

          this.remember(await this.storage.save(saved.key, records, undefined, saved, () => this.pendingMoves.get(previousPath) === move));
          continue;
        }

        if (saved) {
          await this.forget(saved);
          removed.push(...saved.records);
          continue;
        }

        const result = await database.withProviderSnapshots(operations => {
          if (this.pendingMoves.get(previousPath) !== move || this.runtimeFor(record.table) !== runtime || this.dirtyPaths.has(move.path)) return undefined;
          if (unchanged && owner) return operations.relocate(record, owner);
          removed.push(...this.removeRelated(operations, record));

          return null;
        });

        if (result === undefined) { waiting = true; continue; }

        if (result) {
          this.stored.set(sqliteIdentifierKey(record.table), result);
          relocations.push({ previous: record, current: result });
        }
      }

      if (!waiting && this.pendingMoves.get(previousPath) === move) {
        this.pendingMoves.delete(previousPath);
      }
    }

    for (const record of this.stored.values()) {
      if (this.pendingMoves.has(record.sourcePath)) continue;
      if (this.registeredProviders && !this.registeredProviders.has(record.providerId)) continue;
      if (path !== undefined && record.sourcePath !== path) continue;
      if (this.tableRuntimes.get(sqliteIdentifierKey(record.table)) === null) continue;
      const runtime = this.runtimeFor(record.table);
      const owner = runtime ? ownerFor(runtime, record.table) : undefined;

      if (owner && sameSnapshotOwner(record, owner) && record.fingerprint === owner.fingerprint) continue;
      const saved = this.saved.get(sqliteIdentifierKey(record.table));

      if (saved) {
        await this.forget(saved);
        removed.push(...saved.records);
      } else {
        removed.push(...await database.withProviderSnapshots(operations => this.removeRelated(operations, record)));
      }
    }

    for (const runtime of this.definitions) {
      if (!runtime.storageKey || (path !== undefined && runtime.sourcePath !== path)) continue;
      const tables = runtime.definition.requestedTables ?? [];

      if (!tables.length || tables.some(table => this.runtimeFor(table) !== runtime || this.stored.has(sqliteIdentifierKey(table)))) continue;

      try {
        await this.restoreProviderImage(runtime, tables, database);
      } catch (error) {
        this.errors.set(runtime.key, getErrorMessage(error));
      }
    }

    if (relocations.length) await this.publish(removed, relocations);
    else if (removed.length) await this.publish(removed);
  }

  private async restoreProviderImage(runtime: PreparedRuntime, tables: string[], database: SnapshotDatabase): Promise<void> {
    const key = runtime.storageKey;

    if (!key || !this.storage) return;
    const saved = await this.storage.restore(key);

    if (!saved || tables.some(table => this.runtimeFor(table) !== runtime)) return;
    this.assertDeclaredTables(runtime, tables);

    if (saved.records.length !== tables.length || !tables.every(table => saved.records.some(record =>
      record.table === table && record.definitionId === runtime.definition.id && record.providerId === runtime.providerId
      && record.fingerprint === key.fingerprint))) {
      await this.storage.remove(saved);

      return;
    }

    await database.withProviderSnapshots(operations => {
      for (const record of saved.records) {
        operations.assertAvailable(ownerFor(runtime, record.table));
        this.checkSnapshotLimits(record.table, record.sourceBytes, record.columns.length, record.maxSnapshotBytes);
      }
    });

    if (tables.some(table => this.runtimeFor(table) !== runtime)) return;
    this.remember({ ...saved, records: saved.records.map(record => ({ ...record, sourcePath: runtime.sourcePath })) });
    this.errors.delete(runtime.key);
  }

  public async publishReadySnapshots(): Promise<void> {
    await this.queue.enqueue(async () => {
      const records = this.names().flatMap(name => this.ready(name) ?? []);

      if (records.length) await this.publish(records);
    });
  }

  public stale(input: SnapshotRuntime, now = Date.now()): boolean {
    const runtime = this.preparedRuntimes.get(input) ?? prepareRuntime(input);

    if (!this.enabled || this.disposed || (this.retries.get(runtimeKey(runtime))?.next ?? 0) > now) return false;

    return (runtime.definition.requestedTables ?? []).some(table => {
      const record = this.ready(table);

      return !record || record.expiresAt <= now;
    });
  }

  public providerWaitMs(name: string): number {
    const runtime = this.runtimeFor(name);

    if (!runtime) return 0;
    const now = Date.now();
    const start = this.waitStarts.get(runtimeKey(runtime)) ?? now;

    this.waitStarts.set(runtimeKey(runtime), start);

    return Math.max(0, PROVIDER_WAIT_CEILING_MS - (now - start));
  }

  public async waitForSnapshot(name: string, load: Promise<unknown>): Promise<void> {
    try {
      await this.waitAtMost(load, this.providerWaitMs(name));
    }
    catch (error) {
      const runtime = this.runtimeFor(name);

      if (!runtime || !this.errors.has(runtimeKey(runtime))) throw error;

      throw new ProviderSnapshotUnavailableError(getErrorMessage(error), name);
    }
  }

  public async assertReadable(names: readonly string[]): Promise<void> {
    for (const name of names) {
      if (!this.owns(name)) continue;
      if (this.ready(name)) continue;
      let runtime = this.runtimeFor(name);

      if (runtime && this.dirtyPaths.has(runtime.sourcePath)) {
        await this.whenPathIndexed(runtime.sourcePath);
        if (this.ready(name)) continue;
        runtime = this.runtimeFor(name);
      }

      const pending = runtime ? this.pending.get(runtimeKey(runtime)) : undefined;

      if (pending && runtime && this.controllers.has(runtimeKey(runtime))) await this.waitForSnapshot(name, pending.catch(() => {}));

      if (!this.ready(name)) {
        const lastError = this.initializationError ?? (runtime && this.errors.get(runtimeKey(runtime)));
        let message = `Provider table ${name} is not ready.`;

        if (lastError) message = `Provider table ${name}. Last error: ${lastError}`;
        else if (this.tableRuntimes.get(sqliteIdentifierKey(name)) === null) message = `Duplicate provider definition or table name for ${name}.`;
        else if (!runtime) message = `No active definition for provider table ${name}.`;
        else if (this.dirtyPaths.has(runtime.sourcePath)) message = `Waiting for the index of ${runtime.sourcePath} for provider table ${name}.`;

        throw new ProviderSnapshotUnavailableError(message, name);
      }
    }
  }

  public staleReaders(names: readonly string[]): SnapshotRuntime[] {
    return this.definitions.filter(runtime => runtime.definition.requestedTables?.some(table => names.some(name => sqliteIdentifierKey(name) === sqliteIdentifierKey(table))) && this.stale(runtime));
  }

  public refresh(provider: VaultQueryTableProvider, input: SnapshotRuntime, forceRefresh = false): Promise<string[]> {
    const runtime = this.preparedRuntimes.get(input) ?? prepareRuntime(input);
    const id = runtimeKey(runtime);
    const existing = this.pending.get(id);

    const generation = this.generation;

    if (existing) {
      if (!forceRefresh || this.forced.has(existing)) return existing;

      return existing.then(changed => changed.length || !this.isCurrent(runtime, generation)
        ? changed : this.refresh(provider, input, true));
    }

    let resolve!: (tables: string[]) => void;
    let reject!: (error: unknown) => void;
    const operation = new Promise<string[]>((done, fail) => { resolve = done; reject = fail; });

    const lifetime = this.refreshQueue.enqueue(async () => {
      if (this.pending.get(id) !== operation) {
        resolve([]);

        return;
      }

      let changed: string[] | undefined;

      try {
        changed = await this.refreshNow(provider, runtime, generation, forceRefresh);
      }
      catch (error) {
        reject(error);
      }
      finally {
        await provider.whenIdle?.();
      }

      if (changed) resolve(changed);
    });

    void lifetime.catch(reject);
    if (forceRefresh) this.forced.add(operation);
    this.pending.set(id, operation);
    void operation.finally(() => { if (this.pending.get(id) === operation) this.pending.delete(id); }).catch(() => {});

    return operation;
  }

  private assertDeclaredTables(runtime: PreparedRuntime, tables: string[]): void {
    if (!tables.length || new Set(tables.map(sqliteIdentifierKey)).size !== tables.length) {
      throw new Error('Definition snapshots require unique requestedTables.');
    }

    const reserved = new Set(this.staticNames().map(sqliteIdentifierKey));

    for (const table of tables) {
      validateSnapshotTableName(table);
      const declared = this.runtimeFor(table);

      const matches = declared && runtimeKey(declared) === runtimeKey(runtime)
        && runtimeSignature(declared) === runtimeSignature(runtime);

      if (!matches || reserved.has(sqliteIdentifierKey(table))) throw new Error(`Provider table name is duplicated or reserved: ${table}.`);
    }
  }

  private validateResult(result: ProviderRefreshResult, tables: string[]): void {
    if (Object.keys(result.tables).length) throw new Error('Definition snapshot providers must return snapshots, not static row upserts.');
    const snapshots = result.snapshots ?? [];
    const returned = [...snapshots, ...result.unchangedSnapshots ?? []];
    const unique = new Set(returned.map(item => sqliteIdentifierKey(item.table)));

    if (returned.length !== tables.length || unique.size !== returned.length || returned.some(item => !tables.includes(item.table))) {
      throw new Error('Provider returned missing, duplicate, or unreserved snapshots.');
    }

    for (const item of returned) {
      if (!item.revision || !Number.isFinite(item.asOf) || !Number.isFinite(item.expiresAt) || item.expiresAt <= item.asOf) {
        throw new Error('Provider snapshot revision and freshness are invalid.');
      }
    }

    for (const snapshot of snapshots) {
      if (snapshot.kind !== 'table' || snapshot.document.path !== snapshot.table) {
        throw new Error('Provider snapshot must contain a CSV document for its reserved table.');
      }

      const document = snapshot.document;

      this.checkSnapshotLimits(snapshot.table, document.sourceBytes, document.columns.length, snapshot.maxSnapshotBytes);
    }
  }

  private invalidatesSnapshot(error: unknown, materializing: boolean): boolean {
    if (error instanceof SnapshotIndexError || error instanceof ProviderForeignKeyError
      || /foreign key|unique constraint failed/i.test(getErrorMessage(error))) return false;

    if (error instanceof DataFileError) {
      if (['format', 'encoding', 'limit'].includes(error.code)) return true;
      if (error.code === 'ownership') return false;
    }

    return materializing;
  }

  private async persistProviderImage(database: SnapshotDatabase, runtime: PreparedRuntime, result: ProviderRefreshResult, current: () => boolean): Promise<StoredProviderSnapshot[]> {
    const key = runtime.storageKey;

    if (!key) throw new Error('Missing provider storage key.');
    if (!this.storage) throw new Error('Provider storage is not configured.');
    if (!database.createProviderImage) throw new Error('Cannot save this provider database.');
    const snapshots = result.snapshots ?? [];
    const unchanged = result.unchangedSnapshots ?? [];
    const first = runtime.definition.requestedTables?.[0];
    const previous = first ? this.saved.get(sqliteIdentifierKey(first)) : undefined;
    const retained = unchanged.map(metadata => updatedSnapshot(this.ready(metadata.table), ownerFor(runtime, metadata.table), metadata));
    const input = snapshots.length && retained.length && previous ? new Uint8Array(await previous.image.file.arrayBuffer()) : undefined;

    if (!current()) return [];
    const built = snapshots.length ? database.createProviderImage(input, operations =>
      operations.replaceAll(snapshots, table => ownerFor(runtime, table), retained)) : undefined;
    const records = [...built?.result ?? [], ...retained];
    const saved = await this.storage.save(key, records, built?.bytes, previous, current);

    if (!current()) return [];
    for (const record of saved.records) this.saved.set(sqliteIdentifierKey(record.table), saved);

    return records;
  }

  private async refreshNow(provider: VaultQueryTableProvider, runtime: PreparedRuntime, generation: number, forceRefresh: boolean): Promise<string[]> {
    const tables = runtime.definition.requestedTables ?? [];

    const prepared = await this.queue.enqueue(async () => {
      if (!this.isCurrent(runtime, generation)) return undefined;
      await this.initializeNow();
      generation = this.generation;
      if (!this.isCurrent(runtime, generation)) return undefined;
      const database = this.database();

      if (!database) throw new Error('Provider loading is waiting for the main database.');
      this.assertDeclaredTables(runtime, tables);

      await database.withProviderSnapshots(operations => {
        if (!this.isCurrent(runtime, generation)) return;
        this.assertDeclaredTables(runtime, tables);

        for (const table of tables) {
          operations.assertAvailable(ownerFor(runtime, table));
        }
      });

      if (!this.isCurrent(runtime, generation) || database !== this.database()) return undefined;
      const controller = new AbortController();

      this.controllers.set(runtimeKey(runtime), controller);

      return { database, controller };
    });

    if (!prepared) return [];
    const { database, controller } = prepared;
    const current = (): boolean => this.isCurrent(runtime, generation, controller) && this.database() === database;
    let committed = false;
    let materializing = false;

    try {
      const result = await provider.refresh({ providerId: provider.id, definitionId: runtime.definition.id,
        requestedTables: tables, request: runtime.definition.request, existingStatus: this.status(),
        existingSnapshots: tables.flatMap(table => this.ready(table) ?? []), forceRefresh, signal: controller.signal });

      return await this.queue.enqueue(async () => {
        if (!current()) return [];
        this.assertDeclaredTables(runtime, tables);
        this.validateResult(result, tables);
        const snapshots = result.snapshots ?? [];

        materializing = !runtime.storageKey && snapshots.length > 0;

        const records = runtime.storageKey ? await this.persistProviderImage(database, runtime, result, current) : await database.withProviderSnapshots(operations => {
          if (!current()) return [];
          this.assertDeclaredTables(runtime, tables);

          return operations.batch(() => {
            const retained = (result.unchangedSnapshots ?? []).map(metadata => operations.touch(ownerFor(runtime, metadata.table), metadata));

            return [...operations.replaceAll(snapshots, table => ownerFor(runtime, table), retained), ...retained];
          });
        });

        for (const record of records) {
          const previous = this.stored.get(sqliteIdentifierKey(record.table));

          this.schemaChanges.set(sqliteIdentifierKey(record.table), Boolean(previous && (JSON.stringify(previous.columns) !== JSON.stringify(record.columns)
            || JSON.stringify(previous.foreignKeys) !== JSON.stringify(record.foreignKeys))));
          this.stored.set(sqliteIdentifierKey(record.table), record);
        }

        committed = records.length > 0;
        if (!committed) return [];
        this.errors.delete(runtimeKey(runtime));
        this.retries.delete(runtimeKey(runtime));
        const changed = snapshots.map(snapshot => snapshot.table);

        if (changed.length) await this.publish(records.filter(record => changed.includes(record.table)), [], snapshots);

        return changed;
      });
    }
    catch (error) {
      return await this.queue.enqueue(async () => {
        if (!current()) return [];
        this.waitStarts.delete(runtimeKey(runtime));
        this.errors.set(runtimeKey(runtime), getErrorMessage(error));
        const attempts = (this.retries.get(runtimeKey(runtime))?.attempts ?? 0) + 1;

        this.retries.set(runtimeKey(runtime), { attempts, next: Date.now() + Math.min(300_000, 5000 * 2 ** Math.min(attempts - 1, 6)) });

        if (!committed && this.invalidatesSnapshot(error, materializing)) {
          const removed: StoredProviderSnapshot[] = [];

          for (const table of tables) {
            const record = this.stored.get(sqliteIdentifierKey(table));

            if (!record) continue;
            const saved = this.saved.get(sqliteIdentifierKey(table));

            if (saved) {
              await this.forget(saved);
              removed.push(...saved.records);
              continue;
            }

            removed.push(...await database.withProviderSnapshots(operations => current() ? this.removeRelated(operations, record) : []));
          }

          if (removed.length) await this.publish(removed);
        }

        throw error;
      });
    }
    finally {
      if (this.controllers.get(runtimeKey(runtime)) === controller) this.controllers.delete(runtimeKey(runtime));
    }
  }
}
