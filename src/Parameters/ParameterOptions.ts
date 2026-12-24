import { ProviderSnapshotUnavailableError } from '../Providers/ProviderSnapshotUnavailableError';
import { referencedProperties } from 'placeholder-resolver/core';
import type { QueryResult } from '../VaultQueryAPI';
import { coerceWith, sameValue } from './ParameterDefinitions';
import { roundFor } from './ParameterBuiltins';
import { formatUnknownValue, toFiniteNumber } from '../utils/ResultFormatUtils';
import type { ParameterRegistry } from './ParameterRegistry';
import type { ParameterDefinition, ParameterValue } from './ParameterTypes';

export type ParameterBindings = Record<string, Record<string, unknown>>;
export type RunParameterQuery = (sql: string, bindings: ParameterBindings) => Promise<QueryResult[]>;

export function referencedNames(template: string | undefined, root: string): ReadonlySet<string> | null {
  if (!template) return new Set();

  return referencedProperties(template, root, { bindings: { [root]: {} } });
}

export function referencesRoot(template: string | undefined, root: string): boolean {
  return referencedNames(template, root)?.size !== 0;
}

export function referencesAny(template: string | undefined, root: string, names: Iterable<string>): boolean {
  const referenced = referencedNames(template, root);

  if (referenced === null) return true;

  for (const name of names) if (referenced.has(name)) return true;

  return false;
}

export function sqlParameterValues(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, typeof value === 'boolean' ? Number(value) : value]));
}

interface OptionReuse {
  queries: ReadonlySet<string>;
  previous: ReadonlyMap<string, ParameterDefinition>;
  values: Record<string, ParameterValue>;
}

export async function resolveParameterOptions(definitions: readonly ParameterDefinition[], registry: ParameterRegistry, runQuery: RunParameterQuery, stored: (name: string) => unknown, outer: Record<string, unknown>, extraBindings: ParameterBindings, reuse?: OptionReuse): Promise<{ definitions: ParameterDefinition[]; errors: string[] }> {
  const resolved: ParameterDefinition[] = [];
  const errors: string[] = [];
  const visible: Record<string, unknown> = { ...outer };
  const changedValues = new Set<string>();

  for (const declared of definitions) {
    let definition = declared;

    const previous = reuse?.previous.get(declared.name);

    if (declared.optionsQuery && previous && reuse && !reuse.queries.has(declared.optionsQuery)
      && !(changedValues.size && referencesAny(declared.optionsQuery, 'parameter', changedValues))) {
      definition = previous;
    } else if (declared.optionsQuery) {
      for (const name of referencedNames(declared.optionsQuery, 'parameter') ?? []) {
        if (!Object.prototype.hasOwnProperty.call(visible, name)) errors.push(`Parameter "${declared.name}": optionsQuery references {parameter.${name}}, which is not declared before it.`);
      }

      try {
        const rows = await runQuery(declared.optionsQuery, { ...extraBindings, parameter: sqlParameterValues(visible) });

        definition = withRows(declared, rows);
      } catch (error) {
        if (error instanceof ProviderSnapshotUnavailableError && error.providerWait) {
          definition = previous ?? declared;
        } else {
          errors.push(`Parameter "${declared.name}": optionsQuery failed: ${error instanceof Error ? error.message : formatUnknownValue(error)}`);
          definition = { ...declared, options: declared.options ?? [] };
        }
      }
    }

    resolved.push(definition);
    visible[definition.name] = coerceWith(registry, definition, stored(definition.name)) ?? definition.defaultValue;
    if (reuse && !sameValue(visible[definition.name], reuse.values[definition.name])) changedValues.add(definition.name);
  }

  return { definitions: resolved, errors };
}

function withRows(definition: ParameterDefinition, rows: QueryResult[]): ParameterDefinition {
  if (definition.control === 'range') return withLimits(definition, rows);
  const seen = new Set<string>();

  for (const row of rows) {
    const first = firstColumn(row);

    if (first === undefined || first === null) continue;
    const value = formatUnknownValue(first);

    if (!value) continue;
    seen.add(value);
  }

  const options = [...seen];
  let defaultValue: ParameterValue = definition.defaultValue;

  if (definition.defaultAll) defaultValue = [...options];
  else if (definition.type === 'enum' && definition.defaultFromOptions && options.length && !options.includes(formatUnknownValue(defaultValue))) defaultValue = options[0];

  return { ...definition, options, rows, defaultValue };
}

function withLimits(definition: ParameterDefinition, rows: QueryResult[]): ParameterDefinition {
  let min: number | undefined;
  let max: number | undefined;

  for (const row of rows) {
    const value = toFiniteNumber(firstColumn(row));

    if (value === undefined) continue;
    min = min === undefined ? value : Math.min(min, value);
    max = max === undefined ? value : Math.max(max, value);
  }

  if (min === undefined || max === undefined) return definition;
  const round = roundFor(definition.type);
  const limits = { min: round(min), max: round(max) };

  return { ...definition, ...limits, defaultValue: definition.defaultFromOptions ? limits : definition.defaultValue };
}

function firstColumn(row: QueryResult): unknown {
  return Object.values(row)[0];
}
