import { parseYaml } from 'obsidian';
import type { App, EventRef } from 'obsidian';
import type { VaultQuerySettings } from '../Settings/Settings';
import type { ProviderDefinitionCompletionConfig, IndexedProviderDefinitionBlock } from '../Providers/TableProviderTypes';
import type { ProviderImage } from '../Providers/ProviderStorage';
import type { PreparedFileWriteRegistry } from '../WriteSync/PreparedFileWriteRegistry';
import { FilePreviewStaleError, FileWriteApplyError } from '../WriteSync/FileWriteTypes';
import { sqliteIdentifierKey as fold } from '../utils/SqlIdentifierUtils';
import { sha256Hex } from '../utils/Sha256';
import { getErrorMessage } from '../utils/ErrorMessages';
import { isRecord } from '../utils/TypeGuards';
import type { VaultDatabase } from './DatabaseService';
import type { AttachedDatabaseOptions, AttachedDatabaseStatus, AttachedDatabaseRegistration, AttachedDatabaseSchema, AttachedDatabaseChange } from './AttachedDatabaseTypes';
import { AttachedDatabaseFiles } from './AttachedDatabaseFiles';

export const SQLITE_LANGUAGE = 'vaultquery-sqlite';
export const databaseCompletions: ProviderDefinitionCompletionConfig = {
  keys: [
    { label: 'id', detail: 'Database alias used to qualify table names in SQL' },
    { label: 'path', detail: 'Vault-relative path or absolute file path' },
    { label: 'loadMode', detail: 'When to load the database' },
    { label: 'refresh', detail: 'When to check for a new file version' },
    { label: 'refreshMinutes', detail: 'Minutes between scheduled checks' },
  ],
  values: {
    refreshminutes: [{ label: '15', detail: 'Every fifteen minutes (default)' }],
    loadmode: [{ label: 'lazy', detail: 'On first use (default)' }, { label: 'eager', detail: 'During indexing' }],
    refresh: [{ label: 'watch', detail: 'Follow file changes (default)' }, { label: 'interval', detail: 'Check periodically' }, { label: 'manual', detail: 'Only on request' }],
  },
};

function options(input: unknown): Required<AttachedDatabaseOptions> {
  if (!isRecord(input)) throw new Error('Expected a SQLite database definition.');
  const { id, path, loadMode = 'lazy', refresh = 'watch', refreshMinutes = 15 } = input;
  const unknown = Object.keys(input).find(key => !databaseCompletions.keys.some(item => item.label === key));

  if (unknown) throw new Error('Unknown SQLite option: ' + unknown);
  if (typeof id !== 'string' || !/^[a-z][a-z0-9_]*$/i.test(id) || /^(main|temp|sqlite_.*)$/i.test(id)) throw new Error('Choose a database id starting with a letter. main and temp are reserved.');
  if (typeof path !== 'string' || !path.trim()) throw new Error('A database path is required.');
  const file = path.trim().replace(/\\/g, '/');

  if (file.includes('\0') || file.split('/').includes('..')) {
    throw new Error('Use a vault-relative path or an absolute SQLite path without .. segments.');
  }

  if (loadMode !== 'lazy' && loadMode !== 'eager') throw new Error('loadMode must be lazy or eager.');
  if (refresh !== 'watch' && refresh !== 'manual' && refresh !== 'interval') throw new Error('refresh must be watch, interval or manual.');
  if (typeof refreshMinutes !== 'number' || !Number.isSafeInteger(refreshMinutes) || refreshMinutes < 1) throw new Error('refreshMinutes must be a positive integer.');

  return { id, path: file, loadMode, refresh, refreshMinutes };
}

interface Entry {
  config: Required<AttachedDatabaseOptions>;
  sourcePath?: string;
  registration: string;
  snapshot?: { schema: AttachedDatabaseSchema[]; image: ProviderImage; size: number; mtime: number; at: number };
  pending?: Promise<void>;
  error?: string;
  next: number;
  applying?: boolean;
}

export class AttachedDatabases {
  private readonly entries = new Map<string, Entry[]>();
  private readonly files: AttachedDatabaseFiles;
  private readonly events: EventRef[] = [];
  public onStatusChange?: (id?: string) => void;
  private timer?: number;
  private started = false;
  private closed = false;

  constructor(private readonly app: App, private readonly settings: VaultQuerySettings,
    private readonly database: () => VaultDatabase | undefined, private readonly plans: PreparedFileWriteRegistry,
    private readonly changed: (event: AttachedDatabaseChange) => void) {
    this.files = new AttachedDatabaseFiles(app, settings);
  }

  public get enabled(): boolean { return !this.closed && this.settings.enableAttachedDatabases === true; }

  private entry(id: string): Entry {
    if (!this.enabled) throw new Error('Enable Other databases in VaultQuery settings.');
    const entries = this.entries.get(fold(id));

    if (!entries?.length) throw new Error('Unknown attached database: ' + id);
    if (entries.length > 1) throw new Error('Duplicate attached database id: ' + id);

    return entries[0];
  }

  private add(config: Entry['config'], sourcePath?: string): Entry {
    const key = fold(config.id);
    const list = this.entries.get(key) ?? [];
    const entry: Entry = { config, registration: crypto.randomUUID(), sourcePath, next: 0 };

    list.push(entry);
    this.entries.set(key, list);
    this.schedule();
    if (list.length > 1) this.notify(list[0]);
    else if (this.started && config.loadMode === 'eager') void this.load(entry).catch(() => undefined);

    return entry;
  }

  private remove(entry: Entry): void {
    const key = fold(entry.config.id);
    const list = this.entries.get(key);

    if (!list?.includes(entry)) return;
    list.splice(list.indexOf(entry), 1);
    if (!list.length) this.entries.delete(key);
    this.plans.invalidate('sqlite', entry.config.path);
    this.notify(entry);
    if (list.length === 1 && this.started && list[0].config.loadMode === 'eager') void this.load(list[0]).catch(() => undefined);
    if (!this.entries.size) this.stop();
  }

  public async register(input: AttachedDatabaseOptions): Promise<AttachedDatabaseRegistration> {
    const config = options(input);

    this.files.authorize();
    if (this.entries.has(fold(config.id))) throw new Error('Duplicate attached database id: ' + config.id);
    const entry = this.add(config);

    try {
      if (config.loadMode === 'eager') await this.load(entry);
    } catch (error) {
      this.remove(entry);

      throw error;
    }

    return { refresh: () => this.load(entry, true), unregister: () => this.remove(entry) };
  }

  public index(path: string, blocks: IndexedProviderDefinitionBlock[]): void {
    if (!this.enabled && !this.entries.size) return;
    const previous = [...this.entries.values()].flat().filter(entry => entry.sourcePath === path);

    if (this.enabled) for (const block of blocks) {
      if (block.language !== SQLITE_LANGUAGE) continue;

      try {
        const config = options(parseYaml(block.source));
        const same = previous.findIndex(entry => JSON.stringify(entry.config) === JSON.stringify(config));

        if (same >= 0) previous.splice(same, 1);
        else this.add(config, path);
      } catch {
        continue;
      }
    }

    for (const entry of previous) this.remove(entry);
  }

  public clearNotes(): void {
    for (const entries of [...this.entries.values()]) {
      for (const entry of [...entries]) if (entry.sourcePath) this.remove(entry);
    }
  }

  public async start(): Promise<void> {
    this.started = true;
    if (!this.enabled) return;

    for (const entries of this.entries.values()) {
      const entry = entries[0];

      if (entries.length === 1 && entry.config.loadMode === 'eager' && !entry.snapshot) await this.load(entry).catch(() => undefined);
    }
  }

  private schedule(): void {
    if (this.timer !== undefined || !this.enabled) return;
    const vault = this.app.vault;
    const touch = (path: string) => {
      for (const entries of this.entries.values()) {
        const entry = entries[0];

        if (entry?.config.refresh === 'watch' && entry.config.path === path && !entry.applying) entry.next = Date.now() + 250;
      }
    };

    this.events.push(vault.on('modify', file => touch(file.path)), vault.on('create', file => touch(file.path)),
      vault.on('delete', file => touch(file.path)), vault.on('rename', (file, old) => { touch(old); touch(file.path); }));
    this.timer = window.setInterval(() => {
      for (const entries of this.entries.values()) {
        const entry = entries[0];

        if (!this.enabled || entries.length !== 1 || !entry || entry.applying || entry.pending || !entry.next || Date.now() < entry.next) continue;
        if (entry.config.refresh === 'manual' || (!entry.snapshot && !entry.error)) continue;
        void this.load(entry, false, true).catch(() => undefined);
      }
    }, 500);
  }

  private stop(): void {
    if (this.timer !== undefined) window.clearInterval(this.timer);
    this.timer = undefined;
    for (const ref of this.events.splice(0)) this.app.vault.offref(ref);
  }

  public settingsChanged(): void {
    if (!this.enabled) {
      this.stop();
      this.entries.clear();
    }

    this.onStatusChange?.();
  }

  public dispose(): void {
    this.onStatusChange = undefined;
    this.closed = true;
    this.settingsChanged();
  }

  private notify(entry: Entry, old: AttachedDatabaseSchema[] = []): void {
    if (this.closed) return;
    if (!entry.pending) this.onStatusChange?.(entry.config.id);
    const tables = new Set([...old, ...entry.snapshot?.schema ?? []].map(item => entry.config.id + '.' + item.name));

    this.changed({ id: entry.config.id, tables: [...tables] });
  }

  private load(entry: Entry, force = false, check = false): Promise<void> {
    if (entry.pending) return entry.pending;
    if (entry.snapshot && !force && !check && !entry.error) return Promise.resolve();
    const { path, id, refresh, refreshMinutes } = entry.config;
    const validate = () => {
      if (this.entry(id) !== entry) throw new FilePreviewStaleError('Database registration changed.');
    };

    let unchanged = false;
    const task = async () => {
      validate();
      const before = entry.snapshot;
      const db = this.database();

      if (!db) throw new Error('Wait for the vault database to finish indexing.');

      if (check && before && !entry.error) {
        const stat = await this.files.stat(path);

        if (before.size === stat.size && before.mtime === stat.mtime) {
          unchanged = true;

          return;
        }
      }

      const { data, stat } = await this.files.read(path);
      const schema = db.inspectDatabase(data);

      validate();
      const image = { id: crypto.randomUUID(), alias: id, file: this.snapshotFile(entry, data, stat) };

      entry.snapshot = { schema, image, ...stat, at: Date.now() };
      entry.error = undefined;
      this.plans.invalidate('sqlite', path);
      this.notify(entry, before?.schema);
    };

    entry.pending = task().catch(error => {
      const message = getErrorMessage(error);

      if (entry.error !== message) {
        entry.error = message;
        if (this.entries.get(fold(id))?.includes(entry)) this.notify(entry);
      }

      throw error;
    }).finally(() => {
      entry.pending = undefined;
      entry.next = Date.now() + (refresh === 'interval' ? refreshMinutes * 60000 : 3000);
      if (!unchanged) this.onStatusChange?.(id);
    });

    if (!check) this.onStatusChange?.(id);

    return entry.pending;
  }

  private snapshotFile(entry: Entry, data: ArrayBuffer, stat: { size: number; mtime: number }): ProviderImage['file'] {
    if (entry.config.refresh !== 'watch') return new Blob([data]);
    let initial: ArrayBuffer | undefined = data;
    const timer = window.setTimeout(() => { initial = undefined; }, 60000);

    return { arrayBuffer: async () => {
      if (initial) {
        const bytes = initial;

        initial = undefined;
        window.clearTimeout(timer);

        return bytes;
      }

      const current = await this.files.read(entry.config.path);

      if (current.stat.size !== stat.size || current.stat.mtime !== stat.mtime) throw new FilePreviewStaleError('SQLite file changed. Refresh the database.');

      return current.data;
    } };
  }

  public list(): AttachedDatabaseStatus[] {
    if (!this.enabled) return [];

    return [...this.entries.values()].map(list => this.status(list));
  }

  private status(list: Entry[]): AttachedDatabaseStatus {
    const { snapshot, pending, config, sourcePath, error } = list[0];
    const problem = list.length > 1 ? 'Duplicate attached database id: ' + config.id : error;

    return { ...config, sourcePath, bytes: snapshot?.size, lastRefreshAt: snapshot?.at, tableCount: snapshot?.schema.length,
      state: problem ? 'error' : pending ? 'loading' : snapshot ? 'ready' : 'pending', error: problem };
  }

  public loadedSchemas() {
    if (!this.enabled) return [];

    return [...this.entries.values()].flatMap(list => {
      const entry = list[0];

      if (list.length !== 1 || entry.error || !entry.snapshot) return [];

      return entry.snapshot.schema.map(item => ({ alias: entry.config.id, ...item }));
    });
  }

  public async schema(id: string): Promise<AttachedDatabaseSchema[]> {
    const entry = this.entry(id);

    this.files.authorize();
    await this.load(entry);

    return structuredClone(entry.snapshot?.schema ?? []);
  }

  public async prepare(names: string[]): Promise<void> {
    for (const id of new Set(names.map(name => fold(name.split('.')[0])))) {
      const entry = this.entry(id);

      this.files.authorize();
      await this.load(entry);
      if (entry.snapshot) this.files.checkSize(entry.snapshot.size);
    }
  }

  public async requireQualifiedNames(names: string[], relations: readonly string[], provider: (name: string) => boolean): Promise<void> {
    if (!relations.length) return;
    const aliases = new Set(names.map(name => this.entry(name.split('.')[0])));

    for (const name of relations) {
      const key = fold(name);
      const match = [...aliases].find(entry => entry.snapshot?.schema.some(table => fold(table.name) === key));

      if (!match || provider(name)) continue;
      const rows = await this.database()?.all("SELECT 1 FROM main.sqlite_schema WHERE type IN ('table','view') AND name = ? COLLATE NOCASE", [name]);

      if (!rows?.length) throw new Error('Qualify the attached table as ' + match.config.id + '.' + name);
    }
  }

  public images(names: string[]): ProviderImage[] {
    return [...new Set(names.map(name => this.entry(name.split('.')[0])))].map(entry => {
      if (!entry.snapshot || entry.error) throw new Error(entry.error ?? 'Attached database unavailable.');

      return entry.snapshot.image;
    });
  }

  public async preview(id: string, sql: string, params: unknown[]) {
    const assertAccess = this.plans.captureAccess('sqlite');
    const entry = this.entry(id);
    const path = entry.config.path;
    const db = this.database();

    if (!db) throw new Error('Wait for indexing to finish.');
    const { data } = await this.files.read(path);
    const digest = await sha256Hex(data);
    const { output, preview } = db.stageAttachedWrite(data, sql, params);

    this.files.checkSize(output.byteLength);
    if (entry !== this.entry(id)) throw new FilePreviewStaleError();
    preview.planId = this.plans.add('sqlite', [path], { id, path, registration: entry.registration, digest, output }, assertAccess);

    return preview;
  }

  public async apply(planId?: string): Promise<string[]> {
    return this.plans.consume(planId, 'sqlite', (plan, assertAccess) => this.plans.withPath(plan.path, async () => {
      const entry = this.entry(plan.id);
      const check = () => {
        assertAccess();
        if (this.entry(plan.id).registration !== plan.registration) throw new FilePreviewStaleError();
      };

      check();
      entry.applying = true;

      try {
        await this.files.replace(plan, check);
        const affected = [...this.entries.values()].flatMap(list => list.length === 1 && list[0].config.path === plan.path ? list : []);

        try {
          await Promise.all(affected.map(async current => {
            await current.pending?.catch(() => undefined);

            await this.load(current, true);
          }));
        } catch (error) {
          throw new FileWriteApplyError('SQLite file saved, but refresh failed. ' + getErrorMessage(error), 'index', [plan.path], [], [], plan.path);
        }

        return [plan.path];
      } finally {
        entry.applying = false;
      }
    }));
  }

  public describe(source: string) {
    const config = options(parseYaml(source));
    const entries = this.entries.get(fold(config.id));
    const status = entries && this.status(entries);
    const schema = entries?.[0].snapshot?.schema ?? [];

    return { config, status, schema };
  }

  public async refresh(id: string): Promise<void> {
    await this.load(this.entry(id), true);
  }
}
