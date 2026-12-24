import type { FrontmatterValue } from '../EditPlanner';

export function frontmatterValueType(value: unknown): string {
  return value == null ? 'null' : typeof value;
}

export function parseJsonList(value: string): FrontmatterValue[] | null {
  if (!value.trimStart().startsWith('[')) return null;

  try {
    const parsed: unknown = JSON.parse(value);

    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const TYPE_NAMES: Record<string, string> = { array: 'list', tags: 'list', aliases: 'list', date: 'string', datetime: 'string' };

export function convertWrittenValue(value: string, valueType: string | null): FrontmatterValue {
  const lowered = valueType?.toLowerCase() ?? null;
  const currentType = lowered === null ? null : TYPE_NAMES[lowered] ?? lowered;
  const list = parseJsonList(value);

  if (currentType === 'list') return list ?? value.split(',').map(part => part.trim()).filter(part => part.length > 0);
  if (currentType === 'string') return value;
  if (currentType !== 'boolean' && Number.isFinite(Number(value)) && String(Number(value)) === value) return Number(value);
  if (currentType !== 'number' && (value === 'true' || value === 'false')) return value === 'true';
  if (currentType === 'number' || currentType === 'boolean') return value;

  return list ?? value;
}

export function toFrontmatterValue(value: string, valueType: string | null, current: unknown): FrontmatterValue {
  return convertWrittenValue(value, valueType ?? (Array.isArray(current) ? 'list' : frontmatterValueType(current)));
}
