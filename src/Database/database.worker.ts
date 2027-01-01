import { expandRadiusFilters } from './GeoRadius';
import { DatabaseAttachments } from './DatabaseAttachments';
import initSqlJs from 'sql.js';
import type { Database, QueryExecResult, SqlJsStatic, Statement } from 'sql.js';
import { WorkerSQLFunctions } from './WorkerSQLFunctions';
import { sqlSyntaxError, withReadOnlyQuery } from './ReadOnlyQuery';
import { QueryBatchCursors, queryChangesDatabase } from './QueryIteration';
import type { EnabledFeatures } from './DatabaseSchema';
import { initializeDatabase, createIndexes as createIndexesCore, MatRefreshSqlCache } from './SchemaOperations';
import type { IndexCreationState } from './SchemaOperations';
import { StatementCache } from './StatementCache';
import { DatabaseSchemaManager } from './DatabaseSchemaManager';
import { INDEXING_SQL, PREPARED_STATEMENT_CACHE_LIMIT, MAX_ROWS_PER_INSERT_BATCH } from './IndexingQueries';
import type { WorkerRequest, WorkerEvent, WorkerQueryTimings, WorkerResults } from './worker-types';
import type { IndexNoteData } from '../types';
import { getErrorMessage } from '../utils/ErrorMessages';
import { SerialQueue } from '../utils/SerialQueue';
import { setUserSqlFunction, type RegisteredSqlFunction } from '../utils/UserFunctionEvaluator';
import { checkSqlJsDatabaseHealth } from './DatabaseHealth';
import { queryStatementRows, queryStatementValues, runMultiRowInsertBatches, runPreparedStatement } from './StatementRows';
import { batchDeleteRowsByIds } from './BatchDelete';
import { runBatchIndexing, readUserViews, readUserFunctions, readUserTriggers } from './DatabaseCore';
import type { UserViewRow, UserFunctionRow, UserTriggerRow } from './DatabaseCore';
import { tryInsertRebuildBatch } from './RebuildBatch';
import { installUserView, performIndexingOperationsCore } from './IndexingOperations';
import type { IndexBatchMode, IndexingLogger, IndexingDbAdapter } from './IndexingOperations';

let db: Database;

const queryCursors = new QueryBatchCursors(() => db);

let sqlJsModule: SqlJsStatic;
let schemaManager: DatabaseSchemaManager;
const indexState: IndexCreationState = { indexesCreated: false, enabledFeatures: null };
const multiRowInsertSqlCache = new Map<string, string>();

const logger: IndexingLogger = {
  debug: () => {},
  warn: (message: string, ...data: unknown[]) => console.warn(`[Worker] ${message}`, ...data),
  error: (message: string, ...data: unknown[]) => console.error(`[Worker] ${message}`, ...data),
};

const statementCache = new StatementCache(PREPARED_STATEMENT_CACHE_LIMIT);
const registeredFunctions = new Map<string, RegisteredSqlFunction>();
const matRefreshSqlCache = new MatRefreshSqlCache();

function respond(response: WorkerEvent, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    self.postMessage(response, { transfer });
  } else {
    self.postMessage(response);
  }
}

function succeed<R extends WorkerRequest>(request: R, result: WorkerResults[R['type']], transfer?: Transferable[], timings?: WorkerQueryTimings): void {
  respond({ type: 'success', id: request.id, requestType: request.type, result, ...(timings && { timings }) }, transfer);
}

function handleError(id: number, error: unknown): void {
  respond({ type: 'error', id, error: getErrorMessage(error), name: error instanceof Error ? error.name : undefined });
}

function getPreparedStatement(sql: string): Statement {
  return statementCache.get(db, sql);
}

function queryResult(sql: string): QueryExecResult | undefined {
  try {
    return db.exec(sql)[0];
  }
  catch (error) {
    logger.error('Worker query failed', sql, error);

    throw error;
  }
}

function batchDeleteByIds(tableName: string, ids: number[]): void {
  if (ids.length === 0) return;

  batchDeleteRowsByIds(tableName, ids, (sql, params) => db.run(sql, params));
}

function openDatabase(data?: ArrayBuffer, fromDisk = false): void {
  db = new sqlJsModule.Database(data && new Uint8Array(data));
  schemaManager = new DatabaseSchemaManager(db);
  matRefreshSqlCache.invalidate();
  registeredFunctions.clear();
  indexState.indexesCreated = false;
  initializeDatabase(db, () => WorkerSQLFunctions.register(db), Boolean(data && !fromDisk));
}

function createIndexes(features?: EnabledFeatures): void {
  createIndexesCore(db, features, indexState, (message, error) => logger.error(message, error));
}

function checkHealth(): { healthy: boolean; error?: string; diagnostics: Record<string, unknown> } {
  return checkSqlJsDatabaseHealth(db, {
    timestamp: new Date().toISOString(),
    mode: 'worker',
    preparedStatementCount: statementCache.size,
    queryCursorCount: queryCursors.size,
    indexesCreated: indexState.indexesCreated,
  });
}

function createIndexingAdapter(): IndexingDbAdapter {
  const activeDb = db;

  return {
    exec: (sql, params) => queryStatementValues(getPreparedStatement(sql), params),
    run: (sql, params) => activeDb.run(sql, params),
    runPrepared: (sql, params) => {
      const stmt = getPreparedStatement(sql);

      runPreparedStatement(stmt, params);
    },
    batchDeleteByIds: (table, ids) => batchDeleteByIds(table, ids),
    runMultiRowInsert: (base, cols, rows) => runMultiRowInsertBatches(multiRowInsertSqlCache, base, cols, rows, MAX_ROWS_PER_INSERT_BATCH, (sql, params) => {
      activeDb.run(sql, params);
    }),
  };
}

function propertiesMatRefreshSql(): { statements: string[] } | null {
  return matRefreshSqlCache.get(db, getAllPropertyKeys);
}

function registerCustomFunction(name: string, source?: string): void {
  setUserSqlFunction(db, registeredFunctions, name, source);
}

function performIndexingOperations(data: IndexNoteData, mode: IndexBatchMode): void {
  const adapter = createIndexingAdapter();

  performIndexingOperationsCore(adapter, data, mode, {
    propertiesMatRefreshSql,
    registerFunction: registerCustomFunction,
    activateTrigger: null,
  }, logger);
}

function withTx<T>(fn: () => T): T {
  db.run('BEGIN TRANSACTION');

  try {
    const result = fn();

    db.run('COMMIT');

    return result;
  } catch (error) {
    try {
      db.run('ROLLBACK');
    } catch {
      // The original error is more useful than a failed rollback.
    }

    throw error;
  }
}

function workerQueryRows<T>(sql: string, read: (result: QueryExecResult | undefined) => T[]): T[] {
  return read(queryResult(sql));
}

function getAllPropertyKeys(): string[] {
  return schemaManager.getAllPropertyKeys();
}

function getViewNames(): string[] {
  return schemaManager.getViewNames();
}

function getViewColumns(viewName: string): string[] {
  return schemaManager.getViewColumns(viewName);
}

function getAllUserViews(): UserViewRow[] {
  return workerQueryRows(INDEXING_SQL.SELECT_ALL_USER_VIEWS, readUserViews);
}

function getAllUserFunctions(): UserFunctionRow[] {
  return workerQueryRows(INDEXING_SQL.SELECT_ALL_USER_FUNCTIONS, readUserFunctions);
}

function getAllUserTriggers(): UserTriggerRow[] {
  return workerQueryRows(INDEXING_SQL.SELECT_ALL_USER_TRIGGERS, readUserTriggers);
}

const READ_REQUESTS: ReadonlySet<WorkerRequest['type']> = new Set(['syntaxError', 'queryOpen', 'queryNext', 'queryClose', 'getAllPropertyKeys', 'getViewNames', 'getViewColumns',
  'getAllUserViews', 'getAllUserFunctions', 'getAllUserTriggers', 'health']);

function providerImages(request: Extract<WorkerRequest, { type: 'query' | 'queryOpen' }>) {
  return request.images?.map(image => ({
    ...image,
    file: {
      arrayBuffer: () => new Promise<ArrayBuffer>((resolve, reject) => {
        const { port1, port2 } = new MessageChannel();

        port1.onmessage = (event: MessageEvent<ArrayBuffer | string>) => {
          port1.close();
          if (typeof event.data === 'string') reject(new Error(event.data));
          else resolve(event.data);
        };

        respond({ type: 'readProviderImage', id: request.id, imageId: image.id, port: port2 }, [port2]);
      }),
    },
  }));
}

const requests = new SerialQueue();
const attachments = new DatabaseAttachments(() => !queryCursors.size, () => {
  queryCursors.invalidate();
  statementCache.freeAll();
});

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  const received = request.type === 'query' && request.measure ? performance.now() : undefined;

  if (request.type === 'queryNext' || request.type === 'queryClose') void handleRequest(request);
  else void requests.enqueue(() => handleRequest(request, received));
};

async function handleRequest(request: WorkerRequest, received?: number): Promise<void> {
  try {
    const readRequest = READ_REQUESTS.has(request.type) || (request.type === 'query' && !queryChangesDatabase(request.sql));

    if (!readRequest) {
      await queryCursors.settle();
      queryCursors.invalidate();
      attachments.beforeWrite(db);
    }

    switch (request.type) {
      case 'queryOpen': {
        await attachments.prepare(db, sqlJsModule, providerImages(request));
        succeed(request, queryCursors.open(request.sql, request.params));
        break;
      }
      case 'queryNext': {
        const transfers = new Set<ArrayBuffer>();
        const batch = queryCursors.next(request.cursor, transfers);

        succeed(request, batch, [...transfers]);
        break;
      }
      case 'queryClose': {
        queryCursors.close(request.cursor);
        succeed(request, undefined);
        break;
      }
      case 'init': {
        sqlJsModule = await initSqlJs({
          wasmBinary: request.wasmBinary,
        });

        openDatabase();

        db.run('PRAGMA optimize');

        succeed(request, undefined);
        break;
      }

      case 'syntaxError': {
        succeed(request, sqlSyntaxError(sqlJsModule, request.sql));
        break;
      }

      case 'query': {
        if (request.readOnly) await attachments.prepare(db, sqlJsModule, providerImages(request));
        const started = received === undefined ? 0 : performance.now();
        const transfers = new Set<ArrayBuffer>();
        const read = () => {
          const statement = getPreparedStatement(expandRadiusFilters(request.sql, request.params ?? []));

          return queryStatementRows(statement, request.params, transfers, rows => {
            respond({ type: 'queryRows', id: request.id, rows }, [...transfers]);
            transfers.clear();
          });
        };
        const results = request.readOnly ? withReadOnlyQuery(db, request.sql, read) : read();

        succeed(request, results, [...transfers], received === undefined ? undefined : {
          workerQueueMs: started - received, workerSqlMs: performance.now() - started,
        });
        break;
      }

      case 'run': {
        if (request.reuseStatement) runPreparedStatement(getPreparedStatement(request.sql), request.params);
        else db.run(request.sql, request.params);
        succeed(request, db.getRowsModified());
        break;
      }

      case 'runBatch': {
        withTx(() => {
          for (const statement of request.statements) {
            db.run(statement.sql, statement.params);
          }
        });

        succeed(request, undefined);
        break;
      }

      case 'indexNotesBatch': {
        if (request.notesData.length === 0) {
          succeed(request, undefined);
          break;
        }

        if (request.mode === 'realtime' && !indexState.indexesCreated) createIndexes();

        await runBatchIndexing(
          db,
          request.mode === 'rebuild',
          () => withTx(() => {
            if (request.mode === 'rebuild' && tryInsertRebuildBatch(createIndexingAdapter(), request.notesData)) return;

            for (const data of request.notesData) {
              performIndexingOperations(data, request.mode);
            }
          })
        );

        succeed(request, undefined);
        break;
      }

      case 'createIndexes': {
        createIndexes(request.features);
        succeed(request, undefined);
        break;
      }

      case 'registerFunction': {
        registerCustomFunction(request.name, request.source);
        succeed(request, undefined);
        break;
      }

      case 'export': {
        const { buffer } = db.export();

        if (!(buffer instanceof ArrayBuffer)) throw new Error('Database export is not transferable');

        // Transfer instead of structured-clone: the database can be tens of
        // megabytes, and export() already returned a fresh buffer we own.
        succeed(request, buffer, [buffer]);
        break;
      }

      case 'import': {
        statementCache.freeAll();

        db.close();
        attachments.close();
        openDatabase(request.data, request.fromDisk);

        succeed(request, undefined);
        break;
      }

      case 'close': {
        statementCache.freeAll();
        db.close();
        attachments.close();
        matRefreshSqlCache.invalidate();
        succeed(request, undefined);
        break;
      }

      case 'rebuildPropertiesView': {
        matRefreshSqlCache.invalidate();
        schemaManager.rebuildPropertiesView();
        succeed(request, undefined);
        break;
      }

      case 'rebuildTableViews': {
        const rebuilt = schemaManager.rebuildTableViews(request.enableDynamicTableViews);

        succeed(request, rebuilt);
        break;
      }

      case 'getAllPropertyKeys': {
        succeed(request, getAllPropertyKeys());
        break;
      }

      case 'getViewNames': {
        succeed(request, getViewNames());
        break;
      }

      case 'getViewColumns': {
        succeed(request, getViewColumns(request.viewName));
        break;
      }

      case 'getAllUserViews': {
        succeed(request, getAllUserViews());
        break;
      }

      case 'getAllUserFunctions': {
        succeed(request, getAllUserFunctions());
        break;
      }

      case 'getAllUserTriggers': {
        succeed(request, getAllUserTriggers());
        break;
      }

      case 'registerNoteView': {
        succeed(request, installUserView(createIndexingAdapter(), request.path, { view_name: request.name, sql: request.sql }));
        break;
      }

      case 'health': {
        succeed(request, checkHealth());
        break;
      }
    }
  } catch (error) {
    handleError(request.id, error);
  }
}

respond({ type: 'ready' });
