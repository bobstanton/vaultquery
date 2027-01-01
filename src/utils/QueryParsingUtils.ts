import type { ParsedQuery } from '../types';
import { stripTrailingSemicolon, tokenizeSqlStatement } from './SQLParsingUtils';
import { parseKeyValueLines } from './ConfigParsingUtils';
import { QUERY_BLOCK_LAYOUTS } from '../Constants/EditorConstants';
import type { QuerySectionName } from '../Constants/EditorConstants';
import { isRecord } from './TypeGuards';

interface ParsedQuerySections {
  sqlQuery: string;
  templateConfigText: string | null;
  configSection: string | null;
  parametersSection: string | null;
}

type ParseYaml = (yaml: string) => unknown;

export interface ParseQueryBlockOptions {
  forceOutputKind?: 'table' | 'markdown' | 'chart' | 'calendar';
}

export type { ParsedQuery };

export interface QuerySection {
  name: QuerySectionName | 'body';
  start: number;
  end: number;
  markerTo: number;
}

export function querySectionNames(language: string): readonly QuerySectionName[] {
  return QUERY_BLOCK_LAYOUTS[language]?.sections ?? [];
}

function sectionMarkerEnd(line: string, name: QuerySectionName): number {
  const marker = `${name.toLowerCase()}:`;

  if (line.toLowerCase().startsWith(marker)) return marker.length;

  return line.trim().toLowerCase() === marker ? line.length - line.trimStart().length + marker.length : -1;
}

function linesInsideSqlTokens(lines: readonly string[]): Set<number> {
  const inside = new Set<number>();
  const starts: number[] = [];
  let offset = 0;
  let lineIndex = 0;

  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }

  for (const token of tokenizeSqlStatement(lines.join('\n'), true)) {
    while (lineIndex < starts.length && starts[lineIndex] <= token.start) lineIndex++;
    for (let index = lineIndex; index < starts.length && starts[index] < token.end; index++) inside.add(index);
  }

  return inside;
}

export function findQuerySections(lines: readonly string[], language: string): QuerySection[] {
  const names = querySectionNames(language);
  const sections: QuerySection[] = [{ name: 'body', start: 0, end: lines.length, markerTo: 0 }];
  const insideBody = names.length && QUERY_BLOCK_LAYOUTS[language]?.sqlBody ? linesInsideSqlTokens(lines) : new Set<number>();

  lines.forEach((line, index) => {
    if (sections.length === 1 && insideBody.has(index)) return;

    for (const name of names) {
      const markerTo = sectionMarkerEnd(line, name);

      if (markerTo < 0 || sections.some(section => section.name === name)) continue;
      sections[sections.length - 1].end = index;
      sections.push({ name, start: index, end: lines.length, markerTo });

      return;
    }
  });

  return sections;
}

export function splitQuerySections(source: string, language: string): ParsedQuerySections {
  const lines = source.split('\n');
  const sections = findQuerySections(lines, language);
  const section = (name: QuerySectionName): QuerySection | undefined => sections.find(candidate => candidate.name === name);
  const body = (found: QuerySection): string => [lines[found.start].slice(found.markerTo), ...lines.slice(found.start + 1, found.end)].join('\n');
  const template = section('template');
  const config = section('config');
  const parameters = section('queryParameters');

  if (template && config) throw new Error('Use either template: or config:, not both in the same query block.');

  return {
    sqlQuery: stripTrailingSemicolon(lines.slice(0, sections[0].end).join('\n').trim()).trim(),
    templateConfigText: template ? body(template).trim() : null,
    configSection: config ? body(config).replace(/^[ \t]+/, '').trimEnd().replace(/^\n+/, '') : null,
    parametersSection: parameters ? `queryParameters:${body(parameters)}` : null,
  };
}

function parseConfigSection(configText: string, parseYaml: ParseYaml): Record<string, unknown> {
  const lines = configText.split('\n');
  const mappings: Record<string, unknown> = {};

  for (let start = 0; start < lines.length;) {
    const match = lines[start].match(/^(\s*)(fields|defaults):\s*(.*)$/i);

    if (!match) {
      start++;
      continue;
    }

    const key = match[2].toLowerCase();
    const indent = match[1].length;
    let end = start + 1;

    while (end < lines.length && (!lines[end].trim() || lines[end].search(/\S/) > indent)) end++;
    const body = lines.splice(start, end - start);
    const values = parseYaml(match[3] || body.slice(1).join('\n'));

    if (!isRecord(values)) throw new Error(`Expected a mapping under ${key}.`);
    if (key in mappings) throw new Error(`Duplicate ${key} setting.`);
    mappings[key] = values;
  }

  const { output: _output, ...rest } = parseKeyValueLines(lines.join('\n'));

  return { ...rest, ...mappings };
}

export function textOptions(options: Record<string, unknown> | undefined): Record<string, string> | undefined {
  return options && Object.fromEntries(Object.entries(options).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

export function parseQueryBlock(source: string, language: string, parseYaml: ParseYaml, options: ParseQueryBlockOptions = {}): ParsedQuery {
  const sections = splitQuerySections(source, language);

  const result: ParsedQuery = {
    query: sections.sqlQuery
  };

  if (sections.parametersSection) {
    const parsed = parseYaml(sections.parametersSection);

    result.parameters = isRecord(parsed) ? parsed.queryParameters : undefined;
  }

  if (sections.templateConfigText) {
    result.template = sections.templateConfigText;
    result.output = { kind: 'template' };

    return result;
  }

  const parsedConfig = sections.configSection ? parseConfigSection(sections.configSection, parseYaml) : undefined;
  const outputOptions = parsedConfig && Object.keys(parsedConfig).length > 0 ? parsedConfig : undefined;

  if (options.forceOutputKind) {
    result.output = {
      kind: options.forceOutputKind,
      options: outputOptions
    };

    return result;
  }

  if (outputOptions) {
    result.output = {
      kind: 'table',
      options: outputOptions
    };
  }

  return result;
}
