const CSS_DIMENSION_PATTERN = /^\d+(\.\d+)?(px|rem|em|ch|%|vw|vh|vmin|vmax|svh|lvh|dvh)$/i;

export function parseKeyValueLines(text: string | null): Record<string, string> {
  const config: Record<string, string> = {};

  if (!text) return config;

  for (const line of text.split('\n')) {
    const colonIndex = line.indexOf(':');

    if (colonIndex === -1) continue;

    const key = line.slice(0, colonIndex).trim().toLowerCase();
    const value = line.slice(colonIndex + 1).trim();

    if (key && value) config[key] = value;
  }

  return config;
}

export function parseBooleanOption(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  switch (value.trim().toLowerCase()) {
    case 'true':
      return true;
    case 'false':
      return false;
    default:
      return undefined;
  }
}

export function parseBooleanOptionOrNull(value: unknown): boolean | null {
  return parseBooleanOption(value) ?? null;
}

export function parseEnumOption<T extends string>(value: unknown, choices: readonly T[]): T | undefined {
  return typeof value === 'string' ? choices.find(choice => choice === value.trim().toLowerCase()) : undefined;
}

export function parseColumnAlignments(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return;

  return value.split(',').map(entry => parseEnumOption(entry, ['left', 'center', 'right'] as const));
}

export function parseCssDimension(value: unknown, keywords: readonly string[] = []): string | undefined {
  const text = typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '';

  if (/^\d+(\.\d+)?$/.test(text)) return `${text}px`;

  return parseEnumOption(text, keywords) ?? (CSS_DIMENSION_PATTERN.test(text) ? text : undefined);
}

export function parseList(value: unknown): string[] {
  return (typeof value === 'string' || typeof value === 'number' ? String(value) : '').split(',').map(item => item.trim()).filter(Boolean);
}

export function resolveColumn(name: string, columns: readonly string[]): string | undefined {
  return columns.find(column => column === name) ?? columns.find(column => column.toLowerCase() === name.toLowerCase());
}

export function parseColumnList(value: unknown, columns: readonly string[]): string[] {
  return [...new Set(parseList(value).map(name => resolveColumn(name, columns)).filter((column): column is string => column !== undefined))];
}
