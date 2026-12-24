import type { ProviderImage } from '../Providers/ProviderStorage';
import type { IndexBatchMode } from './IndexingOperations';
import { persistDatabase } from './DatabasePersistence';
import { runDatabaseTransaction } from './DatabaseTransactions';
import type { QueryRow, SqlParameter } from './QueryValues';
import { loadWasmBinary, cacheWasmBinaryIfNeeded } from './WasmLoader';
import { getDatabasePath } from '../Settings/Settings';
import type { WorkerCall, WorkerMessage, WorkerRequestType, WorkerEvent, WorkerSuccess, WorkerResults, WorkerQueryTimings } from './worker-types';
import type { IndexNoteData } from '../types';
import type { EnabledFeatures } from './DatabaseSchema';
import type { VaultFileAdapter } from './DatabaseInterface';
import type { WasmSettings } from '../Settings/Settings';
import type { DatabaseHealth } from '../VaultQueryAPI';
import { DatabaseLock } from './DatabaseCore';
import { iterateQueryCursor, QueryIterationInvalidatedError, throwIfQueryAborted } from './QueryIteration';
import type { QueryIterationOptions } from './QueryIteration';
import type { SqlStatement } from './SqlHelpers';
import type { UserViewRow, UserFunctionRow, UserTriggerRow } from './DatabaseCore';
import { logger as rootLogger } from '../utils/logger';
import { elapsedMs } from '../utils/LoadTiming';
import { getErrorMessage } from '../utils/ErrorMessages';
// @ts-expect-error - inline worker import
import DatabaseWorkerImport from './database.worker';
import { sleep } from '../utils/SerialQueue';

const logger = rootLogger.scope('WorkerDatabase');

const DatabaseWorker: unknown = DatabaseWorkerImport;

const HEALTH_CHECK_RETRY_DELAY_MS = 250;
const HEALTH_CHECK_RETRY_TIMEOUT_MS = 2_000;
const WORKER_SETUP_TIMEOUT_MS = 30_000;

async function readStoredDatabase(fileAdapter: VaultFileAdapter | null, path: string): Promise<ArrayBuffer | null> {
  if (!fileAdapter || !await fileAdapter.exists(path)) return null;

  return fileAdapter.readBinary(path);
}

export class WorkerUnavailableError extends Error {}
class WorkerTimeoutError extends WorkerUnavailableError {}

function isWorkerConstructor(value: unknown): value is new () => Worker {
  return typeof value === 'function';
}

class WorkerSchemaProxy {
  constructor(private callWorker: WorkerCall) {}

  getAllPropertyKeys(): Promise<string[]> {
    return this.callWorker({ type: 'getAllPropertyKeys' });
  }

  getViewNames(): Promise<string[]> {
    return this.callWorker({ type: 'getViewNames' });
  }

  getViewColumns(viewName: string): Promise<string[]> {
    return this.callWorker({ type: 'getViewColumns', viewName });
  }

  async rebuildPropertiesView(): Promise<void> {
    await this.callWorker({ type: 'rebuildPropertiesView' });
  }

  rebuildTableViews(enableDynamicTableViews: boolean): Promise<boolean> {
    return this.callWorker({ type: 'rebuildTableViews', enableDynamicTableViews });
  }
}

export class WorkerDatabase {
  private worker: Worker;
  private pendingWorkerCalls = new Map<number, { images?: ProviderImage[]; resolve: (response: WorkerSuccess) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private ready: Promise<void>;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  private closed = false;

  private fileAdapter: VaultFileAdapter | null;
  private databasePath: string;
  private configDir: string;
  private readonly dbLock = new DatabaseLock();
  public readonly schema: WorkerSchemaProxy;

  private constructor(fileAdapter: VaultFileAdapter | null, databasePath: string, configDir: string) {
    this.fileAdapter = fileAdapter;
    this.databasePath = databasePath;
    this.configDir = configDir;

    if (!isWorkerConstructor(DatabaseWorker)) throw new WorkerUnavailableError('Database worker bundle is missing');

    this.worker = new DatabaseWorker();

    this.schema = new WorkerSchemaProxy(this.callWorker.bind(this));

    this.ready = new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new WorkerTimeoutError('Database worker startup timed out')), WORKER_SETUP_TIMEOUT_MS);

      this.readyResolve = () => { window.clearTimeout(timeout); resolve(); };
      this.readyReject = error => { window.clearTimeout(timeout); reject(error); };
    });

    this.worker.onmessage = (event: MessageEvent<WorkerEvent>) => {
      const response = event.data;

      if (response.type === 'ready') {
        this.readyResolve();

        return;
      }

      const pending = this.pendingWorkerCalls.get(response.id);

      if (!pending) {
        logger.warn('Received response for unknown worker call', response.id);

        return;
      }

      if (response.type === 'readProviderImage') {
        const image = pending.images?.find(item => item.id === response.imageId);

        if (!image) response.port.postMessage('Provider database is no longer available.');
        else void image.file.arrayBuffer().then(
          data => response.port.postMessage(data, [data]),
          error => response.port.postMessage(getErrorMessage(error)),
        );

        return;
      }

      this.pendingWorkerCalls.delete(response.id);

      if (response.type === 'error') {
        pending.reject(response.name === 'QueryIterationInvalidatedError' ? new QueryIterationInvalidatedError() : new Error(response.error));
      } else {
        pending.resolve(response);
      }
    };

    this.worker.onerror = (error) => {
      logger.error('Worker error', error);
      this.closed = true;
      this.worker.terminate();

      // A crashed worker will never answer; reject everything in flight so
      // callers don't hang forever.
      const message = error instanceof ErrorEvent && error.message
        ? `Database worker error: ${error.message}`
        : 'Database worker error';

      this.readyReject(new WorkerUnavailableError(message));
      const pending = Array.from(this.pendingWorkerCalls.values());

      this.pendingWorkerCalls.clear();

      for (const call of pending) {
        call.reject(new WorkerUnavailableError(message));
      }
    };
  }

  private async callWorker<T extends WorkerRequestType>(message: WorkerMessage<T>, timeoutMs?: number, transfer?: Transferable[], timings?: Partial<WorkerQueryTimings>, images?: ProviderImage[]): Promise<WorkerResults[T]> {
    await this.ready;
    if (this.closed && message.type !== 'close') throw new WorkerUnavailableError('Database worker closed');

    const id = this.nextId++;
    const workerMessage = { ...message, id, ...(images?.length && { images: images.map(({ id, alias, views }) => ({ id, alias, views })) }) };

    return new Promise<WorkerResults[T]>((resolve, reject) => {
      let timeout: number | null = null;

      const clearWorkerCallTimeout = (): void => {
        if (timeout !== null) {
          window.clearTimeout(timeout);
          timeout = null;
        }
      };

      this.pendingWorkerCalls.set(id, {
        images,
        resolve: response => {
          clearWorkerCallTimeout();

          if (!matchesRequest<T>(response, message.type)) {
            reject(new Error(`Expected a reply to ${message.type}, received ${response.requestType}.`));

            return;
          }

          if (timings && response.timings) Object.assign(timings, response.timings);
          resolve(response.result);
        },
        reject: (error: Error) => {
          clearWorkerCallTimeout();
          reject(error);
        }
      });

      if (timeoutMs !== undefined) {
        timeout = window.setTimeout(() => {
          this.pendingWorkerCalls.delete(id);
          reject(new WorkerTimeoutError(`Worker call "${message.type}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }

      try {
        if (transfer && transfer.length > 0) {
          this.worker.postMessage(workerMessage, transfer);
        } else {
          this.worker.postMessage(workerMessage);
        }
      } catch (error) {
        this.pendingWorkerCalls.get(id)?.reject(error instanceof Error ? error : new Error(String(error)));
        this.pendingWorkerCalls.delete(id);
      }
    });
  }

  public static async create(configDir: string, fileAdapter: VaultFileAdapter | null, pluginDir: string, wasmAdapter: VaultFileAdapter, wasmSettings: WasmSettings): Promise<WorkerDatabase> {
    // Must match VaultDatabase: after transferToMainThread the main-thread
    // database persists via getDatabasePath, so the worker has to load/save
    // the same file.
    const actualDatabasePath = getDatabasePath(configDir);
    const startedAt = performance.now();

    const instance = new WorkerDatabase(
      fileAdapter,
      actualDatabasePath,
      configDir
    );

    try {
      let filesReadAt = startedAt;
      let workerReadyAt = startedAt;

      const [[wasmLoadResult, data]] = await Promise.all([
        Promise.all([loadWasmBinary(wasmAdapter, pluginDir, wasmSettings), readStoredDatabase(fileAdapter, actualDatabasePath)]).finally(() => { filesReadAt = performance.now(); }),
        instance.ready.then(() => { workerReadyAt = performance.now(); }),
      ]);
      const initStartedAt = performance.now();

      await instance.callWorker({ type: 'init', wasmBinary: wasmLoadResult.wasmBinary }, WORKER_SETUP_TIMEOUT_MS);
      await cacheWasmBinaryIfNeeded(wasmLoadResult, wasmAdapter, pluginDir, wasmSettings);
      const wasmInitAt = performance.now();
      const bytes = data?.byteLength ?? 0;

      if (data) await instance.importDatabase(data, true);

      logger.debug('Worker database open phases', { readMs: elapsedMs(startedAt, filesReadAt), workerStartMs: elapsedMs(startedAt, workerReadyAt),
        wasmInitMs: elapsedMs(initStartedAt, wasmInitAt), importMs: elapsedMs(wasmInitAt), bytes });
    } catch (error) {
      instance.worker.terminate();

      throw error;
    }

    return instance;
  }

  // The public methods mirror VaultDatabase over worker messages. Keep the
  // pass-through shape: the boilerplate is the worker boundary.
  public exportDatabase(): Promise<ArrayBuffer> {
    return this.callWorker({ type: 'export' });
  }

  public async importDatabase(data: ArrayBuffer, fromDisk = false): Promise<void> {
    await this.callWorker({ type: 'import', data, fromDisk }, WORKER_SETUP_TIMEOUT_MS, [data]);
  }

  public async saveToDisk(): Promise<void> {
    try {
      await persistDatabase({
        fileAdapter: this.fileAdapter,
        configDir: this.configDir,
        databasePath: this.databasePath,
        exportData: () => this.callWorker({ type: 'export' }),
        debug: (message, details) => logger.debug(message, details),
      });
    } catch (error) {
      logger.error('Failed to save database', error);
    }
  }

  public syntaxError(sql: string): Promise<string | null> {
    return this.callWorker({ type: 'syntaxError', sql });
  }

  public all(sql: string, params: SqlParameter[] = []): Promise<QueryRow[]> {
    return this.callWorker({ type: 'query', sql, params });
  }

  public async allReadOnly(sql: string, params: SqlParameter[] = [], timings?: Partial<WorkerQueryTimings>, images?: ProviderImage[]): Promise<QueryRow[]> {
    const release = await this.acquireDatabaseLock();

    try {
      return await this.callWorker({ type: 'query', sql, params, readOnly: true, ...(timings && { measure: true }) }, undefined, undefined, timings, images);
    } finally {
      release();
    }
  }

  public iterateQueryBatches(sql: string, params: SqlParameter[] = [], options: QueryIterationOptions & { images?: ProviderImage[] } = {}): AsyncGenerator<QueryRow[]> {
    const locked = async <T extends WorkerRequestType>(request: WorkerMessage<T>): Promise<WorkerResults[T]> => {
      const release = await this.acquireDatabaseLock();

      try {
        throwIfQueryAborted(options.signal);

        return await this.callWorker(request, undefined, undefined, undefined, options.images);
      } finally {
        release();
      }
    };

    return iterateQueryCursor({
      open: () => locked({ type: 'queryOpen', sql, params }),
      next: cursor => {
        throwIfQueryAborted(options.signal);

        return this.callWorker({ type: 'queryNext', cursor });
      },
      close: async cursor => {
        if (!this.closed) await this.callWorker({ type: 'queryClose', cursor });
      },
    }, options.signal);
  }

  public run(sql: string, params: SqlParameter[] = [], reuseStatement = false): Promise<number> {
    return this.callWorker({ type: 'run', sql, params, reuseStatement });
  }

  public async runBatch(statements: SqlStatement[]): Promise<void> {
    if (!statements.length) return;
    const release = await this.acquireDatabaseLock();

    try {
      await this.callWorker({ type: 'runBatch', statements });
    }
    finally {
      release();
    }
  }

  public async indexNote(data: IndexNoteData): Promise<void> {
    // The worker opens its own transaction for this message; hold the lock so
    // it can't interleave with a multi-message withTx() transaction.
    const releaseLock = await this.acquireDatabaseLock();

    try {
      await this.callWorker({
        type: 'indexNote',
        data
      });
    } finally {
      releaseLock();
    }
  }

  public async indexNotesBatch(notesData: IndexNoteData[], mode: IndexBatchMode, skipDiskSave: boolean = false): Promise<void> {
    const releaseLock = await this.acquireDatabaseLock();

    try {
      await this.callWorker({
        type: 'indexNotesBatch',
        notesData,
        mode
      });
    } finally {
      releaseLock();
    }

    if (!skipDiskSave) {
      await this.saveToDisk();
    }
  }

  public async createIndexes(features?: EnabledFeatures): Promise<void> {
    await this.callWorker({
      type: 'createIndexes',
      features
    });
  }

  public async registerCustomFunction(name: string, source: string): Promise<void> {
    await this.callWorker({
      type: 'registerFunction',
      name,
      source
    });
  }

  public getAllUserViews(): Promise<UserViewRow[]> {
    return this.callWorker({ type: 'getAllUserViews' });
  }

  public getAllUserFunctions(): Promise<UserFunctionRow[]> {
    return this.callWorker({ type: 'getAllUserFunctions' });
  }

  public getAllUserTriggers(): Promise<UserTriggerRow[]> {
    return this.callWorker({ type: 'getAllUserTriggers' });
  }

  public registerNoteView(path: string, name: string, sql: string): Promise<boolean> {
    return this.callWorker({ type: 'registerNoteView', path, name, sql });
  }

  public functionNeedsRecreation(_functionName: string, _newSource: string): boolean {
    return true;
  }

  public async registerTrigger(triggerName: string, triggerSql: string, sourcePath?: string, _activationSql?: string): Promise<void> {
    await this.callWorker({ type: 'registerTrigger', triggerName, triggerSql, sourcePath });
  }

  public async checkHealth(timeoutMs: number = 10000): Promise<DatabaseHealth> {
    try {
      return await this.callWorker({ type: 'health' }, timeoutMs);
    }
    catch (error) {
      let finalError: unknown = error;

      if (error instanceof WorkerTimeoutError) {
        await sleep(HEALTH_CHECK_RETRY_DELAY_MS);

        try {
          return await this.callWorker({ type: 'health' }, HEALTH_CHECK_RETRY_TIMEOUT_MS);
        }
        catch (retryError) {
          finalError = retryError;
        }
      }

      return {
        healthy: false,
        error: getErrorMessage(finalError),
        diagnostics: {
          timestamp: new Date().toISOString(),
          mode: 'worker',
          workerCallTimedOut: finalError instanceof WorkerTimeoutError,
          pendingWorkerCallCount: this.pendingWorkerCalls.size,
        },
      };
    }
  }

  public async close(save = true): Promise<boolean> {
    if (this.closed) return true;

    try {
      if (save) await this.saveToDisk();
      this.closed = true;
      await this.callWorker({ type: 'close' }, 2000);

      return true;
    } catch (error) {
      logger.error('Close failed', error);

      return false;
    }
    finally {
      this.closed = true;
      this.worker.terminate();

      for (const pending of this.pendingWorkerCalls.values()) {
        pending.reject(new WorkerUnavailableError('Database worker closed'));
      }

      this.pendingWorkerCalls.clear();
    }
  }

  public acquireDatabaseLock(): Promise<() => void> {
    return this.dbLock.acquire();
  }

  /**
   * Run `fn` inside a real transaction on the worker database.
   *
   * The lock is required because the transaction spans multiple worker
   * messages: without it, another caller (e.g. indexNote) could slip a BEGIN
   * between ours and fail, or have its writes swept up in our rollback.
   */
  public async withTx<T>(fn: () => T | Promise<T>): Promise<T> {
    return runDatabaseTransaction({
      acquireLock: () => this.acquireDatabaseLock(),
      execute: sql => this.callWorker({ type: 'run', sql, params: [] }),
      onRollbackError: error => logger.error('Worker transaction rollback failed', error),
    }, fn);
  }
}

function matchesRequest<T extends WorkerRequestType>(response: WorkerSuccess, type: T): response is WorkerSuccess<T> {
  return response.requestType === type;
}
