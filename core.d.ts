interface ParsedQuery {
  query: string;
  output?: {
    kind: 'table' | 'markdown' | 'chart' | 'calendar' | 'template';
    options?: Record<string, unknown>;
  };
  template?: string;
  parameters?: unknown;
}

type ParseYaml = (yaml: string) => unknown;
interface ParseQueryBlockOptions {
    forceOutputKind?: 'table' | 'markdown' | 'chart' | 'calendar';
}

declare function textOptions(options: Record<string, unknown> | undefined): Record<string, string> | undefined;
declare function parseQueryBlock(source: string, language: string, parseYaml: ParseYaml, options?: ParseQueryBlockOptions): ParsedQuery;

export { parseQueryBlock, textOptions };
export type { ParseQueryBlockOptions, ParsedQuery };
