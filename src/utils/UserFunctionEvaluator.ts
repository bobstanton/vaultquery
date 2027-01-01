import type { Database } from 'sql.js';
import { sqliteIdentifierKey } from './SqlIdentifierUtils';

type UserSqlFunction = (...args: unknown[]) => unknown;

export function createUserSqlFunction(source: string): UserSqlFunction {
  const factory: unknown = Reflect.apply(Function, undefined, [`"use strict";\nreturn (${source});`]);
  const evaluated: unknown = typeof factory === 'function' ? Reflect.apply(factory, undefined, []) : undefined;

  if (typeof evaluated !== 'function') {
    throw new Error(`Invalid function definition: expected a function, got ${typeof evaluated}`);
  }

  const sqlFunction = (...args: unknown[]): unknown => Reflect.apply(evaluated, undefined, args);

  return Object.defineProperty(sqlFunction, 'length', { value: evaluated.length });
}

export interface RegisteredSqlFunction {
  source: string;
  arity: number;
}

export function setUserSqlFunction(db: Database, functions: Map<string, RegisteredSqlFunction>, name: string, source?: string): boolean {
  const key = sqliteIdentifierKey(name);
  const current = functions.get(key);

  if (current?.source === source) return false;
  const next = source === undefined ? undefined : createUserSqlFunction(source);

  if (current && current.arity !== next?.length) {
    const removed = () => { throw new Error(`no such function: ${name}`); };

    db.create_function(key, Object.defineProperty(removed, 'length', { value: current.arity }));
    functions.delete(key);
  }

  if (next && source !== undefined) {
    db.create_function(key, next);
    functions.set(key, { source, arity: next.length });
  }

  return true;
}
