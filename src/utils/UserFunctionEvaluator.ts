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
