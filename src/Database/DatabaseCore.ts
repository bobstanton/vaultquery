import type { Database, QueryExecResult } from 'sql.js';
import { readRows } from './QueryValues';

// Logic shared between the main-thread VaultDatabase and the database worker.
// Must stay free of Obsidian imports (directly or transitively): the worker
// bundle cannot load the 'obsidian' module.

export interface UserViewRow {
  view_name: string;
  path: string;
  sql: string;
}

export interface UserFunctionRow {
  function_name: string;
  path: string;
  source: string;
}

export interface UserTriggerRow {
  trigger_name: string;
  path: string;
  trigger_sql: string;
  enabled: number;
}

export const USER_VIEW_COLUMNS = { view_name: 'text', path: 'text', sql: 'text' } as const;
export const USER_FUNCTION_COLUMNS = { function_name: 'text', path: 'text', source: 'text' } as const;
export const USER_TRIGGER_COLUMNS = { trigger_name: 'text', path: 'text', trigger_sql: 'text', enabled: 'number' } as const;

export function readUserViews(result: QueryExecResult | undefined): UserViewRow[] {
  return readRows(result, USER_VIEW_COLUMNS);
}

export function readUserFunctions(result: QueryExecResult | undefined): UserFunctionRow[] {
  return readRows(result, USER_FUNCTION_COLUMNS);
}

export function readUserTriggers(result: QueryExecResult | undefined): UserTriggerRow[] {
  return readRows(result, USER_TRIGGER_COLUMNS);
}

export class DatabaseLock {
  private tail: Promise<void> = Promise.resolve();

  public async acquire(): Promise<() => void> {
    const previous = this.tail;

    return new Promise<() => void>(resolve => {
      this.tail = new Promise<void>(release => { void previous.then(() => resolve(release)); });
    });
  }
}

export async function runBatchIndexing(db: Database, isInitialIndexing: boolean, runInTx: () => void | Promise<void>): Promise<void> {
  if (isInitialIndexing) {
    db.run('PRAGMA foreign_keys = OFF');
  }

  try {
    await runInTx();
  } finally {
    if (isInitialIndexing) {
      db.run('PRAGMA foreign_keys = ON');
    }
  }
}
