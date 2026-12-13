import { isRecord } from '../utils/TypeGuards';
import { parseBooleanOption } from '../utils/ConfigParsingUtils';
import { formatUnknownValue, toFiniteNumber } from '../utils/ResultFormatUtils';
import type { ParameterControlExtension, ParameterDefinition, ParameterRange, ParameterTypeExtension, ParameterValue } from './ParameterTypes';

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const TIME_PATTERN = /^\d{2}:\d{2}(:\d{2})?$/;
const NUMERIC_TYPES = ['int', 'float'];

export type ParameterControlRule = Omit<ParameterControlExtension, 'render'>;

export function isParameterRange(value: unknown): value is ParameterRange {
  return isRecord(value) && typeof value.min === 'number' && typeof value.max === 'number';
}

export function isParameterValue(value: unknown): value is ParameterValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || (Array.isArray(value) && value.every(item => typeof item === 'string')) || isParameterRange(value);
}

export function splitLabel(label: string): { text: string; context?: string } {
  const match = label.match(/^(.*?)\s+\(([^()]+)\)$/);

  return match ? { text: match[1], context: match[2] } : { text: label };
}

function clamp(value: number, min: number | undefined, max: number | undefined): number {
  if (min !== undefined && value < min) return min;
  if (max !== undefined && value > max) return max;

  return value;
}

export function localDateTime(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function roundFor(type: string): (value: number) => number {
  return type === 'int' ? Math.round : (value: number): number => value;
}

export function defaultStep(type: string): number | undefined {
  if (type === 'int') return 1;

  return type === 'float' ? 0.1 : undefined;
}

function isAllowedOption(definition: ParameterDefinition, value: string): boolean {
  if (definition.optionsQuery && !definition.options?.length) return true;

  return definition.options?.includes(value) ?? false;
}

function coerceNumber(raw: unknown, definition: ParameterDefinition): number | undefined {
  const value = toFiniteNumber(raw);

  return value === undefined ? undefined : roundFor(definition.type)(clamp(value, definition.min, definition.max));
}

function coerceRange(raw: unknown, definition: ParameterDefinition): ParameterRange | undefined {
  let low: number | undefined;
  let high: number | undefined;

  if (isParameterRange(raw)) {
    low = raw.min;
    high = raw.max;
  } else if (Array.isArray(raw) && raw.length >= 2) {
    low = toFiniteNumber(raw[0]);
    high = toFiniteNumber(raw[1]);
  } else if (typeof raw === 'string' && raw.includes(',')) {
    const parts = raw.split(',');

    low = toFiniteNumber(parts[0]);
    high = toFiniteNumber(parts[1]);
  }

  if (low === undefined || high === undefined) return undefined;
  if (low > high) [low, high] = [high, low];
  const round = roundFor(definition.type);

  return { min: round(clamp(low, definition.min, definition.max)), max: round(clamp(high, definition.min, definition.max)) };
}

function coerceText(pattern: RegExp, raw: unknown): string | undefined {
  const value = typeof raw === 'string' ? raw.trim() : '';

  return pattern.test(value) ? value : undefined;
}

const numericType = (type: 'int' | 'float'): ParameterTypeExtension => ({
  type,
  defaultControl: ({ min, max }) => min !== undefined && max !== undefined ? 'slider' : 'number',
  coerce: coerceNumber,
  emptyValue: definition => definition.control === 'range' ? { min: definition.min ?? 0, max: definition.max ?? 100 } : definition.min ?? 0,
});

export const BUILTIN_TYPES: readonly ParameterTypeExtension[] = [
  numericType('int'),
  numericType('float'),
  {
    type: 'string',
    defaultControl: ({ hasOptions }) => hasOptions ? 'combobox' : 'text',
    coerce: raw => raw === undefined || raw === null ? undefined : formatUnknownValue(raw),
    emptyValue: () => '',
  },
  {
    type: 'boolean',
    defaultControl: () => 'toggle',
    coerce: parseBooleanOption,
    emptyValue: () => false,
  },
  {
    type: 'date',
    defaultControl: () => 'date',
    coerce: raw => raw instanceof Date && !Number.isNaN(raw.getTime()) ? raw.toISOString().slice(0, 10) : coerceText(ISO_DATE_PATTERN, raw),
    emptyValue: () => localDateTime(new Date()).slice(0, 10),
  },
  {
    type: 'datetime',
    defaultControl: () => 'datetime',
    coerce: raw => {
      if (raw instanceof Date && !Number.isNaN(raw.getTime())) return localDateTime(raw);
      const value = typeof raw === 'string' ? raw.trim() : '';

      if (ISO_DATETIME_PATTERN.test(value)) return value;

      return ISO_DATE_PATTERN.test(value) ? `${value}T00:00` : undefined;
    },
    emptyValue: () => localDateTime(new Date()),
  },
  {
    type: 'time',
    defaultControl: () => 'time',
    coerce: raw => coerceText(TIME_PATTERN, raw),
    emptyValue: () => localDateTime(new Date()).slice(11, 16),
  },
  {
    type: 'enum',
    defaultControl: () => 'dropdown',
    coerce: (raw, definition) => {
      const value = formatUnknownValue(raw);

      return isAllowedOption(definition, value) ? value : undefined;
    },
    emptyValue: definition => definition.options?.[0] ?? '',
  },
  {
    type: 'list',
    defaultControl: () => 'multiselect',
    coerce: (raw, definition) => Array.isArray(raw) ? raw.map(formatUnknownValue).filter(item => isAllowedOption(definition, item)) : undefined,
    emptyValue: () => [],
  },
];

const needsMinMax = (definition: ParameterDefinition): boolean => definition.min === undefined || definition.max === undefined;

export const BUILTIN_CONTROL_RULES = [
  {
    control: 'slider',
    types: NUMERIC_TYPES,
    validate: definition => needsMinMax(definition) ? 'slider needs min and max.' : undefined,
  },
  {
    control: 'range',
    types: NUMERIC_TYPES,
    coerce: coerceRange,
    validate: (definition, hasOptionsQuery) => {
      if (hasOptionsQuery && (definition.min !== undefined || definition.max !== undefined)) {
        return 'a range with an optionsQuery takes min and max from the query.';
      }

      return needsMinMax(definition) && !hasOptionsQuery ? 'range needs min and max, or an optionsQuery.' : undefined;
    },
  },
  { control: 'number', types: NUMERIC_TYPES },
  { control: 'text', types: ['string'] },
  { control: 'combobox', types: ['string'] },
  { control: 'dropdown', types: ['enum'] },
  { control: 'segmented', types: ['enum'] },
  { control: 'toggle', types: ['boolean'] },
  { control: 'multiselect', types: ['list'] },
  { control: 'date', types: ['date'] },
  { control: 'datetime', types: ['datetime'] },
  { control: 'time', types: ['time'] },
] as const satisfies readonly ParameterControlRule[];

export type BuiltinControl = (typeof BUILTIN_CONTROL_RULES)[number]['control'];

export function coerceParameterValue(definition: ParameterDefinition, raw: unknown, coercers: { type?: ParameterTypeExtension; control?: ParameterControlExtension | ParameterControlRule }): ParameterValue | undefined {
  if (raw === undefined) return undefined;
  if (coercers.control?.coerce) return coercers.control.coerce(raw, definition);

  return coercers.type?.coerce(raw, definition);
}
