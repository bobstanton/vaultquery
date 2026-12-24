import { parseColumnList } from '../utils/ConfigParsingUtils';

export interface MarkdownColumnSelection {
  all: boolean;
  columns: ReadonlySet<string>;
}

const ALL_MARKDOWN_COLUMNS: MarkdownColumnSelection = { all: true, columns: new Set<string>() };

export function parseMarkdownColumns(options: Record<string, unknown> | undefined, columns: readonly string[]): MarkdownColumnSelection {
  if (typeof options?.markdown === 'string' && options.markdown.trim().toLowerCase() === 'all') return ALL_MARKDOWN_COLUMNS;

  return { all: false, columns: new Set(parseColumnList(options?.markdown, columns)) };
}

export function markdownColumnsSignature(selection: MarkdownColumnSelection): string {
  return selection.all ? 'all' : Array.from(selection.columns).sort().join(',');
}

export function shouldRenderMarkdownColumn(selection: MarkdownColumnSelection, column: string): boolean {
  return selection.all || selection.columns.has(column);
}

export function markdownCellSource(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return;

  return value.replace(/(`{3,}|~{3,})[ \t]*vaultquery[^\n]*/gi, '$1sql');
}
