import { assertDataFileReads } from '../Tabular/TabularAccess';
import type { VaultQuerySettings } from '../Settings/Settings';
import { ERROR_MESSAGES } from '../utils/ErrorMessages';
import { FilePreviewStaleError } from './FileWriteTypes';
import type { PreparedDml } from '../Services/PreviewService';
import type { PreparedMarkdownChanges } from '../Services/WriteSyncService';
import type { ProviderImage } from '../Providers/ProviderStorage';
import type { VaultDatabase } from '../Database/DatabaseService';
import type { PreparedCsvWrite } from '../Tabular/TabularWriteService';
import type { PreparedOtherFiles } from '../OtherFiles/OtherFileWriteService';

export interface PreparedMarkdownWrite {
  preview: PreparedDml;
  changes: PreparedMarkdownChanges;
  database: VaultDatabase;
  images?: ProviderImage[];
}

interface PlanData {
  sqlite: import('../Database/AttachedWrites').AttachedWrite;
  markdown: PreparedMarkdownWrite;
  'data-file': PreparedCsvWrite;
  other_files: PreparedOtherFiles;
}

type Kind = keyof PlanData;
interface Entry<T> {
  paths: readonly string[];
  data: T;
  expires: number;
  assertAccess: () => void;
}

type PlanMaps = { [K in Kind]: Map<string, Entry<PlanData[K]>> };

export class PreparedFileWriteRegistry {
  private readonly plans: PlanMaps = { sqlite: new Map(), markdown: new Map(), 'data-file': new Map(), other_files: new Map() };
  private readonly kinds = new Map<string, Kind>();
  private readonly pendingPaths = new Map<string, Promise<unknown>>();
  private readonly active = new Set<Promise<unknown>>();
  private timer?: number;
  private disposed = false;
  private configuration?: string;
  private currentDatabase?: object;
  private revision = 0;

  constructor(private readonly settings: VaultQuerySettings, private readonly database: () => object | undefined) {}

  updateAccess(): void {
    const settings = this.settings, database = this.database();

    const key = JSON.stringify([settings.allowWriteOperations, settings.allowDeleteNotes, settings.indexingInterval,
      settings.indexImageMetadata, settings.enableExifKit, settings.otherFileContentExtensions, settings.excludePatterns, settings.dataFileMaxSizeMiB,
      settings.enableAttachedDatabases, settings.allowAttachedDatabaseWrites, settings.providerStorageLimitMiB, settings.externalRoots, settings.enableDataFileReads, settings.maxFileSizeKB, settings.enabledFeatures]);

    if (key === this.configuration && database === this.currentDatabase) return;
    this.configuration = key;
    this.currentDatabase = database;
    this.revision++;
    this.invalidate();
  }

  captureAccess(kind: Kind): () => void {
    this.updateAccess();
    const revision = this.revision;

    const assertAccess = () => {
      this.updateAccess();

      if (this.disposed || !this.currentDatabase || revision !== this.revision) {
        throw new FilePreviewStaleError('File preview was invalidated because settings or database changed. Generate a fresh preview.');
      }

      if (kind === 'sqlite' && (!this.settings.enableAttachedDatabases || !this.settings.allowAttachedDatabaseWrites)) {
        throw new Error('Enable Other databases and allow writes to attached databases in VaultQuery settings.');
      }

      if (kind === 'data-file') assertDataFileReads(this.settings);
      if (!this.settings.allowWriteOperations) throw new Error(ERROR_MESSAGES.WRITE_OPERATIONS_DISABLED);
      if (this.settings.indexingInterval !== 'realtime') throw new Error('File writes require real-time indexing.');
    };

    assertAccess();

    return assertAccess;
  }

  add<K extends Kind>(kind: K, paths: readonly string[], data: PlanData[K], assertAccess: () => void): string {
    assertAccess();
    this.expire();
    const id = crypto.randomUUID();

    this.plans[kind].set(id, { paths: [...paths], data, expires: Date.now() + 5 * 60_000, assertAccess });
    this.kinds.set(id, kind);
    this.schedule();

    return id;
  }

  kind(id: string | undefined): Kind | undefined {
    this.updateAccess();
    this.expire();

    return id ? this.kinds.get(id) : undefined;
  }

  async consume<K extends Kind, R>(id: string | undefined, kind: K, work: (data: PlanData[K], assertAccess: () => void) => Promise<R>): Promise<R> {
    this.updateAccess();
    this.expire();
    const plan = id ? this.plans[kind].get(id) : undefined;

    if (!id || !plan || this.disposed) throw new FilePreviewStaleError();
    this.discard(id);

    const operation = Promise.resolve().then(() => {
      plan.assertAccess();

      return work(plan.data, plan.assertAccess);
    });

    this.active.add(operation);

    try {
      return await operation;
    }
    finally {
      this.active.delete(operation);
    }
  }

  discard(id: string): void {
    const kind = this.kinds.get(id);

    if (!kind) return;
    this.plans[kind].delete(id);
    this.kinds.delete(id);
    this.schedule();
  }

  invalidate(kind?: Kind, path?: string): void {
    for (const [id, planKind, plan] of this.entries()) {
      if ((!kind || planKind === kind) && (!path || plan.paths.includes(path))) this.discard(id);
    }
  }

  async withPath<T>(path: string, work: () => Promise<T>): Promise<T> {
    const operation = (this.pendingPaths.get(path) ?? Promise.resolve()).catch(() => {}).then(work);

    this.pendingPaths.set(path, operation);

    try {
      return await operation;
    }
    finally {
      if (this.pendingPaths.get(path) === operation) this.pendingPaths.delete(path);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.invalidate();

    await Promise.allSettled([...this.active]);
  }

  private entries(): Array<[string, Kind, Entry<unknown>]> {
    return [...this.kinds].flatMap(([id, kind]): Array<[string, Kind, Entry<unknown>]> => {
      const plan = this.plans[kind].get(id);

      return plan ? [[id, kind, plan]] : [];
    });
  }

  private expire(): void {
    for (const [id, , plan] of this.entries()) {
      if (plan.expires <= Date.now()) this.discard(id);
    }
  }

  private schedule(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;

    if (this.kinds.size) {
      const expiry = this.entries().reduce((earliest, [, , plan]) => Math.min(earliest, plan.expires), Infinity);

      this.timer = window.setTimeout(() => { this.timer = undefined; this.expire(); }, Math.max(1, expiry - Date.now()));
    }
  }
}
