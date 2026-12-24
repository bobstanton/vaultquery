import { FileSystemAdapter } from 'obsidian';
import { Platform } from 'obsidian';
import type { App } from 'obsidian';
import { capacitorFileSystem } from './CapacitorFileSystem';
import type { ExternalFileSystem } from './ExternalRootService';
import type { ExternalRootRuntime } from './ExternalRootService';
import type { ExternalWatch } from './ExternalRootService';
import type { ExternalWatchListener } from './ExternalRootService';

interface NodeFileSystemAccess {
  fs: unknown;
  fsPromises: unknown;
}

type NodeFilePromises = Pick<ExternalFileSystem, 'readdir' | 'stat' | 'realpath' | 'open'>;
type NodeWatch = (path: string, options: { recursive: boolean }, listener: ExternalWatchListener) => WatchHandle;

interface NodeDatabaseWriter {
  writeFile(path: string, data: Uint8Array, options: { flag: string; mode: number }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

function supportsDatabaseWrites(value: NodeFilePromises): value is NodeFilePromises & NodeDatabaseWriter {
  return ['writeFile', 'rename', 'unlink'].every(name => typeof Reflect.get(value, name) === 'function');
}

interface WatchHandle {
  close(): void;
  on?(event: 'error', listener: (error: unknown) => void): unknown;
}

export interface ExternalCapabilities {
  files: boolean;
  watch: boolean;
}

export function createExternalRuntime(app: App): ExternalRootRuntime {
  return {
    vaultPath: () => app.vault.adapter instanceof FileSystemAdapter ? app.vault.adapter.getBasePath() : null,
    fileSystem: () => fileSystem(app),
    watch: () => watch(app),
  };
}

export function externalCapabilities(app: App): ExternalCapabilities {
  return { files: fileSystem(app) !== undefined, watch: watch(app) !== undefined };
}

function fileSystem(app: App): ExternalFileSystem | undefined {
  return nodeFileSystem(app) ?? capacitorFileSystem();
}

function nodeAccess(app: App): NodeFileSystemAccess | undefined {
  if (!Platform.isDesktopApp) return undefined;

  const adapter = app.vault.adapter;

  return { fs: 'fs' in adapter ? adapter.fs : undefined, fsPromises: 'fsPromises' in adapter ? adapter.fsPromises : undefined };
}

function isNodeFilePromises(value: unknown): value is NodeFilePromises {
  return typeof value === 'object' && value !== null && ['readdir', 'stat', 'realpath', 'open'].every(name => typeof Reflect.get(value, name) === 'function');
}

function isNodeWatch(value: unknown): value is NodeWatch {
  return typeof value === 'function';
}

function nodeFileSystem(app: App): ExternalFileSystem | undefined {
  const promises = nodeAccess(app)?.fsPromises;

  if (!isNodeFilePromises(promises)) return undefined;

  return {
    writer: supportsDatabaseWrites(promises) ? {
      write: (path, data) => promises.writeFile(path, new Uint8Array(data), { flag: 'wx', mode: 0o600 }),
      rename: (from, to) => promises.rename(from, to),
      remove: path => promises.unlink(path),
    } : undefined,
    readdir: (path, options) => promises.readdir(path, options),
    stat: path => promises.stat(path),
    realpath: path => promises.realpath(path),
    open: (path, flags) => promises.open(path, flags),
    readFile: async path => new Uint8Array(await FileSystemAdapter.readLocalFile(path)),
  };
}

function watch(app: App): ExternalWatch | undefined {
  const fs = nodeAccess(app)?.fs;
  const watcher: unknown = typeof fs === 'object' && fs !== null ? Reflect.get(fs, 'watch') : undefined;

  if (!isNodeWatch(watcher)) return undefined;

  return (path, options, listener, onError) => {
    const handle = watcher(path, options, listener);

    handle.on?.('error', error => {
      try {
        handle.close();
      } catch {
        /* A failed native watcher may already be closed. */
      }

      onError?.(error);
    });

    return handle;
  };
}
