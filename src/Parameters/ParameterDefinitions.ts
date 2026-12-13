import { isRecord } from '../utils/TypeGuards';
import { parseBooleanOption, parseCssDimension, parseEnumOption } from '../utils/ConfigParsingUtils';
import { formatUnknownValue, toFiniteNumber } from '../utils/ResultFormatUtils';
import { coerceParameterValue, defaultStep } from './ParameterBuiltins';
import type { ParameterRegistry } from './ParameterRegistry';
import type { ParameterControlsOptions, ParameterDefinition, ParameterDraft, ParameterValue } from './ParameterTypes';

export interface ParsedParameters {
  definitions: ParameterDefinition[];
  errors: string[];
}

const NAME_PATTERN = /^[A-Za-z_]\w*$/;

export function coerceWith(registry: ParameterRegistry, definition: ParameterDefinition, raw: unknown): ParameterValue | undefined {
  return coerceParameterValue(definition, raw, { type: registry.type(definition.type), control: registry.control(definition.control) });
}

export function parameterControlsOptions(layout: unknown, collapsed: unknown): ParameterControlsOptions {
  return { layout: parseEnumOption(layout, ['horizontal', 'vertical'] as const) ?? 'horizontal', collapsed: parseBooleanOption(collapsed) };
}

export function parseParameterDefinitions(raw: unknown, registry: ParameterRegistry): ParsedParameters {
  const definitions: ParameterDefinition[] = [];
  const errors: string[] = [];

  if (raw === undefined || raw === null) return { definitions, errors };
  const seen = new Set<string>();

  for (const entry of Array.isArray(raw) ? raw : [raw]) {
    const parsed = parseEntry(entry, registry, seen);

    if (typeof parsed === 'string') {
      errors.push(parsed);
      continue;
    }

    seen.add(parsed.name);
    definitions.push(parsed);
  }

  return { definitions, errors };
}

function parseEntry(entry: unknown, registry: ParameterRegistry, seen: ReadonlySet<string>): ParameterDefinition | string {
  if (!isRecord(entry)) return 'Each queryParameters entry must be a mapping with a name.';
  const record = entry;
  const name = typeof record.name === 'string' ? record.name.trim() : '';

  if (!NAME_PATTERN.test(name)) return `Invalid parameter name "${formatUnknownValue(record.name)}". Use letters, digits and underscores, starting with a letter.`;
  if (seen.has(name)) return `Duplicate parameter name "${name}".`;
  const type = record.type === undefined || record.type === null || record.type === '' ? 'string' : formatUnknownValue(record.type).trim();
  const typeExtension = registry.type(type);

  if (!typeExtension) return `Parameter "${name}": unknown type "${type}". Supported: ${registry.typeNames().join(', ')}.`;
  const { min, max } = parseLimits(record);
  const options = parseOptions(record.options);
  const optionsQuery = typeof record.optionsQuery === 'string' && record.optionsQuery.trim() ? record.optionsQuery.trim() : undefined;
  const hasControl = record.control !== undefined && record.control !== null && record.control !== '';
  const control = hasControl ? formatUnknownValue(record.control).trim() : typeExtension.defaultControl({ min, max, hasOptions: Boolean(options || optionsQuery) });
  const controlExtension = registry.control(control);

  if (!controlExtension) return `Parameter "${name}": unknown control "${control}". Supported: ${registry.controlNames().join(', ')}.`;
  if (typeExtension.controls && !typeExtension.controls.includes(control)) return `Parameter "${name}": ${type} parameters use the ${typeExtension.controls.join(' or ')} control.`;
  if (controlExtension.types && !controlExtension.types.includes(type)) return `Parameter "${name}": ${control} needs a ${controlExtension.types.join(' or ')} type.`;

  if ((type === 'enum' || type === 'list') && !controlExtension.freeEntry && !options?.length && !optionsQuery) {
    return `Parameter "${name}": ${type} parameters need options or an optionsQuery.`;
  }

  const scale = parseEnumOption(record.scale, ['linear', 'log'] as const);
  const showValue = parseBooleanOption(record.showValue);
  const width = parseCssDimension(record.width);

  if (record.scale !== undefined && scale === undefined) return `Parameter "${name}": scale must be linear or log.`;
  if (record.showValue !== undefined && showValue === undefined) return `Parameter "${name}": showValue must be true or false.`;
  if (record.width !== undefined && width === undefined) return `Parameter "${name}": width must be a positive CSS length such as 240px or 50%.`;
  if ((scale || showValue !== undefined) && control !== 'range') return `Parameter "${name}": scale and showValue need control: range.`;
  const extra = parseExtra(record, registry, { name, type, control });

  if (typeof extra === 'string') return `Parameter "${name}": ${extra}`;
  const label = typeof record.label === 'string' && record.label.trim() ? record.label.trim() : name;
  const step = toFiniteNumber(record.step) ?? defaultStep(type);
  const declared = { name, type, control, label, defaultValue: '', extra, min, max, step, scale, showValue, width, options, optionsQuery };
  const invalid = controlExtension.validate?.(declared, Boolean(optionsQuery));

  if (invalid) return `Parameter "${name}": ${invalid}`;
  if (type === 'list' && typeof record.default === 'string' && record.default.trim().toLowerCase() === 'all') return { ...declared, defaultAll: true, defaultValue: [...(options ?? [])] };

  return {
    ...declared,
    defaultValue: coerceWith(registry, declared, record.default) ?? typeExtension.emptyValue(declared),
    defaultFromOptions: record.default === undefined && optionsQuery !== undefined ? true : undefined,
  };
}

function parseExtra(record: Record<string, unknown>, registry: ParameterRegistry, draft: ParameterDraft): Record<string, unknown> | string {
  const extra: Record<string, unknown> = {};

  for (const key of registry.keyExtensions()) {
    if (record[key.key] === undefined) continue;
    const result = key.parse(record[key.key], draft);

    if ('error' in result) return result.error;
    extra[key.key] = result.value;
  }

  return extra;
}

export function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length && left.every((item, i) => sameValue(item, right[i]));
  if (left instanceof Date) return right instanceof Date && left.getTime() === right.getTime();
  if (!isRecord(left) || !isRecord(right) || Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
  if (left instanceof Uint8Array && right instanceof Uint8Array) return left.length === right.length && left.every((byte, i) => byte === right[i]);
  const keys = Object.keys(left);

  return keys.length === Object.keys(right).length && keys.every(key => Object.prototype.hasOwnProperty.call(right, key) && sameValue(left[key], right[key]));
}

export function changedNames(previous: readonly ParameterDefinition[], next: readonly ParameterDefinition[]): Set<string> {
  const changed = new Set<string>();

  if (previous === next) return changed;
  const before = new Map(previous.map(definition => [definition.name, definition]));

  for (const definition of next) {
    if (!sameValue(before.get(definition.name), definition)) changed.add(definition.name);
    before.delete(definition.name);
  }

  for (const name of before.keys()) changed.add(name);

  return changed;
}

function parseLimits(record: Record<string, unknown>): { min?: number; max?: number } {
  let min = toFiniteNumber(record.min);
  let max = toFiniteNumber(record.max);

  if ((min === undefined || max === undefined) && record.range !== undefined) {
    const parts = Array.isArray(record.range) ? record.range : formatUnknownValue(record.range).split(',');

    min ??= toFiniteNumber(parts[0]);
    max ??= toFiniteNumber(parts[1]);
  }

  if (min !== undefined && max !== undefined && min > max) [min, max] = [max, min];

  return { min, max };
}

function parseOptions(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const options = (Array.isArray(raw) ? raw : formatUnknownValue(raw).split(',')).map(value => formatUnknownValue(value).trim()).filter(Boolean);

  return options.length ? options : undefined;
}
