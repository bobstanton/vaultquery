import type { ProviderImage } from '../Providers/ProviderStorage';
import type { IndexBatchMode } from './IndexingOperations';
import type { QueryRow, SqlParameter } from './QueryValues';
import type { QueryBatch } from './QueryIteration';
import type { UserFunctionRow, UserTriggerRow, UserViewRow } from './DatabaseCore';
import type { DatabaseHealth } from '../VaultQueryAPI';
import type { IndexNoteData } from '../types';
import type { EnabledFeatures } from './DatabaseSchema';
import type { SqlStatement } from './SqlHelpers';

export type WorkerRequest =
  | { type: 'init'; id: number; wasmBinary: ArrayBuffer }
  | { type: 'syntaxError'; id: number; sql: string }
  | { type: 'query'; images?: Omit<ProviderImage, 'file'>[]; id: number; sql: string; params: SqlParameter[]; readOnly?: boolean; measure?: boolean }
  | { type: 'queryOpen'; images?: Omit<ProviderImage, 'file'>[]; id: number; sql: string; params: SqlParameter[] }
  | { type: 'queryNext'; id: number; cursor: number }
  | { type: 'queryClose'; id: number; cursor: number }
  | { type: 'run'; id: number; sql: string; params: SqlParameter[]; reuseStatement?: boolean }
  | { type: 'runBatch'; id: number; statements: SqlStatement[] }
  | { type: 'indexNote'; id: number; data: IndexNoteData }
  | { type: 'indexNotesBatch'; id: number; notesData: IndexNoteData[]; mode: IndexBatchMode }
  | { type: 'createIndexes'; id: number; features?: EnabledFeatures }
  | { type: 'registerFunction'; id: number; name: string; source: string }
  | { type: 'close'; id: number }
  | { type: 'export'; id: number }
  | { type: 'import'; id: number; data: ArrayBuffer; fromDisk?: boolean }
  | { type: 'rebuildPropertiesView'; id: number }
  | { type: 'rebuildTableViews'; id: number; enableDynamicTableViews: boolean }
  | { type: 'getAllPropertyKeys'; id: number }
  | { type: 'getViewNames'; id: number }
  | { type: 'getViewColumns'; id: number; viewName: string }
  | { type: 'getAllUserViews'; id: number }
  | { type: 'getAllUserFunctions'; id: number }
  | { type: 'getAllUserTriggers'; id: number }
  | { type: 'registerNoteView'; id: number; path: string; name: string; sql: string }
  | { type: 'registerTrigger'; id: number; triggerName: string; triggerSql: string; sourcePath?: string }
  | { type: 'health'; id: number };

type WithoutId<T> = T extends { id: number } ? Omit<T, 'id'> : never;

export type WorkerRequestBody = WithoutId<WorkerRequest>;

export type WorkerRequestType = WorkerRequest['type'];

export type WorkerMessage<T extends WorkerRequestType> = Extract<WorkerRequestBody, { type: T }>;

export interface WorkerResults {
  init: undefined;
  syntaxError: string | null;
  query: QueryRow[];
  queryOpen: number;
  queryNext: QueryBatch;
  queryClose: undefined;
  run: number;
  runBatch: undefined;
  indexNote: undefined;
  indexNotesBatch: undefined;
  createIndexes: undefined;
  registerFunction: undefined;
  close: undefined;
  export: ArrayBuffer;
  import: undefined;
  rebuildPropertiesView: undefined;
  rebuildTableViews: boolean;
  getAllPropertyKeys: string[];
  getViewNames: string[];
  getViewColumns: string[];
  getAllUserViews: UserViewRow[];
  getAllUserFunctions: UserFunctionRow[];
  getAllUserTriggers: UserTriggerRow[];
  registerNoteView: boolean;
  registerTrigger: undefined;
  health: DatabaseHealth;
}

export type WorkerCall = <T extends WorkerRequestType>(message: WorkerMessage<T>) => Promise<WorkerResults[T]>;

export interface WorkerQueryTimings {
  workerQueueMs: number;
  workerSqlMs: number;
}

export type WorkerEvent = WorkerResponse | { type: 'readProviderImage'; id: number; imageId: string; port: MessagePort };

export interface WorkerSuccess<T extends WorkerRequestType = WorkerRequestType> {
  type: 'success';
  id: number;
  requestType: T;
  result: WorkerResults[T];
  timings?: WorkerQueryTimings;
}

export type WorkerResponse =
  | WorkerSuccess
  | { type: 'error'; id: number; error: string; name?: string }
  | { type: 'ready' };
