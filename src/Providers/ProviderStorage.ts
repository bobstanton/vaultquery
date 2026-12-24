import type { DataAdapter } from 'obsidian';
import { sha256HexOfText } from '../utils/Sha256';
import { isRecord } from '../utils/TypeGuards';
import { parseStoredSnapshot } from './ProviderSnapshotOperations';
import type { StoredProviderSnapshot } from './ProviderSnapshotOperations';
import type { ProviderRefreshDefinition, ProviderDefinitionCompletionConfig } from './TableProviderTypes';

export interface ProviderStorageKey {
  ownerId: string;
  relativePath: string;
  fingerprint: string;
  memory: boolean;
  group?: string;
}

export interface ProviderImage {
  alias?: string;
  id: string;
  file: Pick<Blob, 'arrayBuffer'>;
  views?: { name: string; sql: string }[];
}

export interface SharedRefresh {
  definitionId: string;
  definitionBlockHash: string;
  tableName: string;
  rowCount: number;
  lastRefreshAt: number;
  expiresAt?: number;
  dataAsOf?: number;
}

interface SharedMetadata {
  fingerprint: string;
  refreshes: SharedRefresh[];
}

function sharedMetadata(value: unknown): SharedMetadata | undefined {
  if (value === undefined) return;
  if (!isRecord(value) || typeof value.fingerprint !== 'string' || !Array.isArray(value.refreshes)
    || !value.refreshes.every((row): row is SharedRefresh => isRecord(row)
      && typeof row.definitionId === 'string' && typeof row.definitionBlockHash === 'string' && typeof row.tableName === 'string'
      && typeof row.rowCount === 'number' && typeof row.lastRefreshAt === 'number'
      && (row.dataAsOf === undefined || typeof row.dataAsOf === 'number')
      && (row.expiresAt === undefined || typeof row.expiresAt === 'number'))) throw new Error('Invalid shared provider metadata.');

  return { fingerprint: value.fingerprint, refreshes: value.refreshes };
}

export interface StoredProviderDatabase {
  shared?: SharedMetadata;
  records: StoredProviderSnapshot[];
  image: ProviderImage & { size: number };
  key: ProviderStorageKey;
}

export function storageCompletions(config?: ProviderDefinitionCompletionConfig): ProviderDefinitionCompletionConfig {
  return {
    ...config,
    keys: [
      ...(config?.keys ?? []),
      { label: 'storage', detail: 'Where to store the tables' },
      { label: 'storageName', detail: 'Optional subfolder for tables stored on disk' },
    ],
    values: {
      ...config?.values,
      storage: [
        { label: 'disk', detail: 'Keep tables in the plugin storage folder across restarts' },
        { label: 'memory', detail: 'Keep tables in memory for this session only' },
      ],
    },
  };
}

export function splitStorage(source: string) {
  const options = new Map<string, string>();
  const body = source.split('\n').filter(line => {
    const match = /^(storage|storageName):\s*(.*?)\s*(?:\s+#.*)?$/iu.exec(line);

    if (!match) return true;
    const key = match[1].toLowerCase();

    if (options.has(key)) throw new Error(`Duplicate ${match[1]} setting.`);
    options.set(key, match[2].replace(/^(["'])(.*)\1$/, '$2'));

    return false;
  }).join('\n');
  const storage = options.get('storage')?.toLowerCase();
  const group = options.get('storagename');

  if (storage !== undefined && storage !== 'disk' && storage !== 'memory') throw new Error('Storage must be disk or memory.');

  if (group !== undefined && (storage !== 'disk' || !/^[a-z][a-z0-9_-]{0,47}$/i.test(group))) {
    throw new Error('storageName requires storage: disk and a name of up to 48 letters, digits, underscores or hyphens starting with a letter.');
  }

  return { body, storage, group: group?.toLowerCase() };
}

export async function providerStorageKey(providerId: string, definition: ProviderRefreshDefinition, options: ReturnType<typeof splitStorage>): Promise<ProviderStorageKey | undefined> {
  if (!options.storage) return undefined;
  const id = await sha256HexOfText(JSON.stringify([providerId, definition.id]));
  const legacyName = (options.group ?? 'downloads') + '-' + id;
  const fingerprint = await sha256HexOfText(JSON.stringify([legacyName, options.storage, definition.requestedTables, definition.request]));

  const table = definition.requestedTables?.[0] ?? '';

  if (!/^[a-z][a-z0-9_]*$/i.test(table)) throw new Error('Provider storage requires a valid table name.');
  const safeName = (value: string) => /^(database|con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(value) ? '~' + value : value;
  const base = table.length > 120 ? table.slice(0, 80) + '-' + id : safeName(table);
  const relativePath = (options.group ? safeName(options.group) + '/' : '') + base + '.db';

  return { ownerId: id, relativePath, fingerprint, group: options.group, memory: options.storage === 'memory' };
}

function parseManifest(text: string) {
  const data: unknown = JSON.parse(text);

  if (!isRecord(data) || data.version !== 1 || typeof data.id !== 'string' || !/^[a-f0-9-]{36}$/.test(data.id)
    || typeof data.bytes !== 'number' || !Number.isSafeInteger(data.bytes) || data.bytes <= 0
    || !Array.isArray(data.records) || (!data.records.length && !data.shared)) throw new Error('Invalid provider storage manifest.');

  const records = data.records.map(value => {
    const record = parseStoredSnapshot(JSON.stringify(value));

    if (!record) throw new Error('Invalid stored provider table metadata.');

    return record;
  });

  return { id: data.id, bytes: data.bytes, records, shared: sharedMetadata(data.shared), ownerId: data.ownerId };
}

type Manifest = ReturnType<typeof parseManifest>;

export class ProviderStorage {
  constructor(private readonly adapter: DataAdapter, private readonly directory: string, private readonly vault: () => string, private readonly limit: () => number) {}

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (!navigator.locks) return work();

    return navigator.locks.request('vaultquery-downloads-' + await sha256HexOfText(this.vault()), work);
  }

  private checkSize(bytes: number): void {
    if (bytes > this.limit() * 1048576) throw new Error(`Provider database exceeds the ${this.limit()} MiB limit in VaultQuery settings.`);
  }

  private path(key: ProviderStorageKey): string {
    return this.directory + '/' + key.relativePath;
  }

  private async ensureDirectory(path: string): Promise<void> {
    if (await this.adapter.exists(path)) return;

    try {
      await this.adapter.mkdir(path);
    } catch (error) {
      if (!await this.adapter.exists(path)) throw error;
    }
  }

  private async removeIfPresent(path: string): Promise<void> {
    if (await this.adapter.exists(path)) await this.adapter.remove(path);
  }

  private async recover(path: string): Promise<void> {
    const meta = path + '.json';
    const adapter = this.adapter;

    if (await adapter.exists(meta + '.previous')) {
      if (!await adapter.exists(meta)) {
        if (await adapter.exists(path + '.previous')) {
          await this.removeIfPresent(path);

          await adapter.rename(path + '.previous', path);
        }

        await adapter.rename(meta + '.previous', meta);
      } else {
        await this.removeIfPresent(path + '.previous');

        await adapter.remove(meta + '.previous');
      }
    } else if (!await adapter.exists(meta) && await adapter.exists(meta + '.pending') && !await adapter.exists(path + '.pending')) {
      await this.removeIfPresent(path);
    }

    await this.removeIfPresent(path + '.pending');

    await this.removeIfPresent(meta + '.pending');
  }

  private async publish(path: string, manifest: Manifest, bytes: ArrayBuffer | undefined, current: () => boolean): Promise<void> {
    const adapter = this.adapter;
    const meta = path + '.json';

    const parent = path.slice(0, path.lastIndexOf('/'));

    await this.ensureDirectory(this.directory);
    if (parent !== this.directory) await this.ensureDirectory(parent);

    try {
      if (bytes) {
        await adapter.writeBinary(path + '.pending', bytes);
        if ((await adapter.stat(path + '.pending'))?.size !== bytes.byteLength) throw new Error('Incomplete provider database write.');
      }

      await adapter.write(meta + '.pending', JSON.stringify({ version: 1, ...manifest }));
      if (!current()) throw new Error('Saving provider data was canceled.');

      if (await adapter.exists(meta)) {
        await adapter.rename(meta, meta + '.previous');
        if (bytes) await adapter.rename(path, path + '.previous');
      }

      if (bytes) await adapter.rename(path + '.pending', path);

      await adapter.rename(meta + '.pending', meta);
    } catch (error) {
      await this.recover(path);

      throw error;
    }

    await this.removeIfPresent(path + '.previous').then(() => this.removeIfPresent(meta + '.previous')).catch(() => undefined);
  }

  private async manifest(key: ProviderStorageKey): Promise<Manifest | undefined> {
    const path = this.path(key);

    await this.recover(path);

    if (!await this.adapter.exists(path + '.json')) {
      if (await this.adapter.exists(path)) throw new Error('A file already occupies ' + path);

      return undefined;
    }

    const manifest = parseManifest(await this.adapter.read(path + '.json'));

    if (manifest.ownerId !== key.ownerId) throw new Error('Another provider definition owns ' + path);

    return manifest;
  }

  private stored(key: ProviderStorageKey, manifest: Manifest): StoredProviderDatabase {
    const { id, bytes, records } = manifest;
    const file = {
      arrayBuffer: () => this.exclusive(async () => {
        const path = this.path(key);

        if ((await this.manifest(key))?.id !== id) throw new Error('The provider database changed. Retry the query.');
        this.checkSize(bytes);
        const data = await this.adapter.readBinary(path);

        if (data.byteLength !== bytes) throw new Error('The provider database is incomplete.');

        return data;
      }),
    };

    return { key, records, shared: manifest.shared, image: { id, size: bytes, file } };
  }

  public async restore(key: ProviderStorageKey): Promise<StoredProviderDatabase | undefined> {
    if (key.memory) return;

    return this.exclusive(async () => {
      const manifest = await this.manifest(key);

      if (!manifest) return;
      this.checkSize(manifest.bytes);
      if ((await this.adapter.stat(this.path(key)))?.size !== manifest.bytes) throw new Error('The provider database is incomplete.');

      return this.stored(key, manifest);
    });
  }

  public async save(key: ProviderStorageKey, records: StoredProviderSnapshot[], bytes: Uint8Array | undefined, previous: StoredProviderDatabase | undefined, current: () => boolean, shared?: SharedMetadata): Promise<StoredProviderDatabase> {
    const id = bytes ? crypto.randomUUID() : previous?.image.id;
    const size = bytes?.byteLength ?? previous?.image.size;

    if (!id || !size) throw new Error('Cannot update a missing provider database.');
    if (!key.memory) this.checkSize(size);
    const buffer = bytes && (bytes.buffer instanceof ArrayBuffer && !bytes.byteOffset && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer);

    if (key.memory) {
      const file = buffer ? new Blob([buffer]) : previous?.image.file;

      if (!file) throw new Error('Missing provider database.');

      return { key, records, shared, image: { id, size, file } };
    }

    return this.exclusive(async () => {
      const existing = await this.manifest(key);

      if (existing?.id !== previous?.image.id) throw new Error('Provider storage changed in another window. Reload VaultQuery and retry.');
      const manifest = { id, bytes: size, records, shared, ownerId: key.ownerId };

      await this.publish(this.path(key), manifest, buffer, current);

      return this.stored(key, manifest);
    });
  }

  public async remove(database: StoredProviderDatabase): Promise<void> {
    if (database.key.memory) return;

    await this.exclusive(async () => {
      if ((await this.manifest(database.key))?.id !== database.image.id) return;
      const path = this.path(database.key);

      await this.removeIfPresent(path);

      await this.removeIfPresent(path + '.json');
    });
  }

  public async clear(): Promise<void> {
    await this.exclusive(async () => {
      if (await this.adapter.exists(this.directory)) {
        const root = await this.adapter.list(this.directory);
        const directories = [root, ...await Promise.all(root.folders.map(folder => this.adapter.list(folder)))];

        for (const { files } of directories) {
          const suffix = /\.db\.json(?:\.previous|\.pending)?$/;
          const paths = new Set<string>();

          for (const file of files) {
            if (!suffix.test(file)) continue;

            const text = await this.adapter.read(file);

            try {
              const { ownerId } = parseManifest(text);

              if (typeof ownerId === 'string' && /^[a-f0-9]{64}$/.test(ownerId)) paths.add(file.replace(suffix, '.db'));
            } catch {
              continue;
            }
          }

          for (const path of paths) {
            if (path.toLowerCase() === this.directory.toLowerCase() + '/database.db') continue;
            await this.recover(path);
            await this.removeIfPresent(path);

            await this.removeIfPresent(path + '.json');
          }
        }
      }
    });
  }
}
