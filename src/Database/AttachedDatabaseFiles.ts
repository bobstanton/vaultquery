import type { App, TFile } from 'obsidian';
import type { VaultQuerySettings } from '../Settings/Settings';
import { isMissing, type DatabaseFileWriter, type ExternalStat } from '../External/ExternalRootService';
import { isAbsoluteRootPath } from '../External/ExternalRootSettings';
import { createExternalRuntime } from '../External/ExternalRuntime';
import { sha256Hex } from '../utils/Sha256';
import { FilePreviewStaleError } from '../WriteSync/FileWriteTypes';
import type { AttachedWrite } from './AttachedWrites';

export class AttachedDatabaseFiles {
  constructor(private readonly app: App, private readonly settings: VaultQuerySettings) {}

  public authorize(): void {
    if (!this.settings.enableAttachedDatabases) throw new Error('Enable Other databases in VaultQuery settings.');
  }

  private fileSystem() {
    const fs = createExternalRuntime(this.app).fileSystem();

    if (!fs) throw new Error('Absolute SQLite paths are unavailable on this device.');

    return fs;
  }

  private async databaseStat(path: string): Promise<{ size: number; mtime: number }> {
    const fs = this.fileSystem();

    const stat = await fs.stat(path);

    if (!stat.isFile()) throw new Error('Expected a SQLite file.');

    for (const suffix of ['-wal', '-journal']) {
      const sidecar = path + suffix;
      let journal: ExternalStat;

      try {
        journal = await fs.stat(sidecar);
      } catch (error) {
        if (isMissing(error)) continue;
        const split = sidecar.lastIndexOf('/');
        const siblings = await fs.readdir(sidecar.slice(0, split) || '/', { withFileTypes: true });

        if (siblings.some(file => file.name.toLowerCase() === sidecar.slice(split + 1).toLowerCase())) throw error;
        continue;
      }

      if (journal.size) throw new Error('Use a standalone SQLite snapshot without an active WAL or journal.');
    }

    return { size: stat.size, mtime: stat.mtimeMs };
  }

  public checkSize(bytes: number): void {
    checkSize(bytes, this.settings);
  }

  public async stat(path: string) {
    this.authorize();
    if (isAbsoluteRootPath(path)) return this.databaseStat(path);

    return vaultStat(this.app, path);
  }

  public async read(path: string) {
    return readSnapshot(() => this.stat(path), async () => isAbsoluteRootPath(path)
      ? new Uint8Array(await this.fileSystem().readFile(path)).buffer
      : this.app.vault.adapter.readBinary(path), this.settings);
  }

  private async writer(path: string): Promise<DatabaseFileWriter> {
    if (isAbsoluteRootPath(path)) {
      const fs = this.fileSystem();

      if (!fs.writer) throw new Error('The filesystem cannot safely replace this SQLite file.');
      if ((await fs.realpath(path)).replace(/\\/g, '/') !== path) throw new Error('Use the direct SQLite path for writes.');

      return { ...fs.writer, read: name => fs.readFile(name) };
    }

    const adapter = this.app.vault.adapter;

    return {
      read: async name => new Uint8Array(await adapter.readBinary(name)),
      write: (name, data) => adapter.writeBinary(name, data),
      rename: (from, to) => adapter.rename(from, to),
      remove: name => adapter.remove(name),
    };
  }

  public async replace(plan: AttachedWrite, assertAccess: () => void): Promise<void> {
    const { path, output, digest } = plan;

    this.authorize();
    this.checkSize(output.byteLength);
    const writer = await this.writer(path);
    const prefix = path + '.vq-' + crypto.randomUUID();
    const pending = prefix + '.pending';
    const backup = prefix + '.backup';

    try {
      await writer.write(pending, output);
      const staged = await writer.read(pending);
      const expected = new Uint8Array(output);

      if (staged.length !== expected.length || staged.some((byte, index) => byte !== expected[index])) {
        throw new Error('The staged SQLite file failed verification. The original was left unchanged.');
      }

      if (await sha256Hex((await this.read(path)).data) !== digest) throw new FilePreviewStaleError();
      assertAccess();
      await writer.rename(path, backup);

      try {
        assertAccess();

        await writer.rename(pending, path);
      } catch (error) {
        try {
          await writer.rename(backup, path);
        } catch {
          throw new Error('Could not restore the original database. Recover it from ' + backup);
        }

        throw error;
      }
    } catch (error) {
      await writer.remove(pending).catch(() => undefined);

      throw error;
    }

    await writer.remove(backup).catch(() => undefined);
  }
}

function checkSize(bytes: number, settings: VaultQuerySettings): void {
  if (bytes > settings.providerStorageLimitMiB * 1048576) throw new Error('SQLite file exceeds the configured database size limit.');
}

async function vaultStat(app: App, path: string) {
  const adapter = app.vault.adapter;
  const stat = await adapter.stat(path);

  if (!stat || stat.type !== 'file') throw new Error('Missing SQLite file: ' + path);

  for (const suffix of ['-wal', '-journal']) {
    if ((await adapter.stat(path + suffix))?.size) throw new Error('Use a standalone SQLite snapshot without an active WAL or journal.');
  }

  return { size: stat.size, mtime: stat.mtime };
}

async function readSnapshot(statFile: () => Promise<{ size: number; mtime: number }>, read: () => Promise<ArrayBuffer>, settings: VaultQuerySettings) {
  const stat = await statFile();

  checkSize(stat.size, settings);
  const data = await read();
  const after = await statFile();

  if (data.byteLength !== stat.size || after.size !== stat.size || after.mtime !== stat.mtime) throw new FilePreviewStaleError('SQLite file changed while being read.');

  return { data, stat };
}

export function readDatabasePreview(app: App, file: TFile, settings: VaultQuerySettings) {
  const path = file.path;

  return readSnapshot(() => vaultStat(app, path), () => app.vault.adapter.readBinary(path), settings);
}
