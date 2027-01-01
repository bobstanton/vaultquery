import { parseFenceLine } from './MarkdownFenceUtils';
import type { SectionCache } from 'obsidian';

interface MarkdownTable {
  table_index: number;
  table_name?: string;
  block_id?: string;
  start_offset: number;
  end_offset: number;
  line_number: number;
}

export interface ParsedMarkdownTable {
  headers: string[];
  rows: string[][];
  totalLines: number;
  dataStartLine: number;
}

export class MarkdownTableUtils {
  private static *iterateTables(lines: string[], sections?: readonly SectionCache[]): Generator<{ startLine: number; endLineExclusive: number }> {
    if (sections) {
      for (const section of sections) {
        if (section.type !== 'table') continue;
        const startLine = section.position.start.line;
        const endLineExclusive = section.position.end.line + 1;

        if (this.isHeader(lines, startLine)) yield { startLine, endLineExclusive };
      }

      return;
    }

    let fence: string | undefined;
    let yaml = lines[0]?.trim() === '---' && lines.slice(1).some(line => line.trim() === '---');

    for (let i = 0; i < lines.length - 1; i++) {
      if (yaml) {
        if (i && lines[i].trim() === '---') yaml = false;
        continue;
      }

      const marker = parseFenceLine(lines[i]);

      if (fence) {
        if (marker && marker.marker.startsWith(fence) && !marker.language) fence = undefined;
        continue;
      }

      if (marker) {
        fence = marker.marker;
        continue;
      }

      if (!this.isHeader(lines, i)) continue;
      let endLineExclusive = i + 2;

      while (endLineExclusive < lines.length && this.isTableRow(lines[endLineExclusive])) endLineExclusive++;
      yield { startLine: i, endLineExclusive };
      i = endLineExclusive - 1;
    }
  }

  private static isHeader(lines: string[], index: number): boolean {
    const separator = lines[index + 1];

    if (!separator?.includes('|') || !this.isTableRow(lines[index])) return false;
    const cells = this.splitTableRow(separator);

    return cells.length === this.splitTableRow(lines[index]).length && this.isSeparatorCells(cells);
  }

  static assertUniqueHeaders(header: readonly string[], path: string): void {
    if (new Set(header).size !== header.length) throw new Error('Duplicate table column in ' + path);
  }

  static escapeTableCell(value: string): string {
    return value.replace(/\|/g, '\\|').replace(/\r\n?|\n/g, '<br>');
  }

  static splitTableRow(line: string): string[] {
    const cells: string[] = [];
    let current = '';

    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      const next = line[i + 1];

      if (char === '\\' && next === '|') {
        current += '|';
        i++;
        continue;
      }

      if (char === '|') {
        cells.push(current.trim());
        current = '';
        continue;
      }

      current += char;
    }

    cells.push(current.trim());

    if (cells.length > 0 && cells[0] === '') {
      cells.shift();
    }

    if (cells.length > 0 && cells[cells.length - 1] === '') {
      cells.pop();
    }

    return cells;
  }

  static detectAllTables(content: string, contentOffset: number = 0, noteTitle?: string, sections?: readonly SectionCache[]): MarkdownTable[] {
    const lines = content.split('\n');
    const lineOffsets = this.buildLineStartOffsets(lines);
    const tables: MarkdownTable[] = [];
    let tableIdx = 0;
    let currentHeading: string | undefined;
    let headingScanFrom = 0;

    for (const { startLine, endLineExclusive } of this.iterateTables(lines, sections)) {
      for (let i = headingScanFrom; i <= startLine; i++) {
        const headingMatch = lines[i].match(/^(#{1,6})\s+(.+)$/);

        if (headingMatch) {
          currentHeading = headingMatch[2].trim();
        }
      }

      let j = endLineExclusive;
      let block_id: string | undefined;
      let blockLine = j;

      while (blockLine < lines.length && !lines[blockLine].trim()) blockLine++;

      if (blockLine < lines.length) {
        const blockMatch = lines[blockLine].match(/^\s*\^([\w-]+)\s*$/);

        if (blockMatch) {
          block_id = blockMatch[1];
          j = blockLine + 1;
        }
      }

      tables.push({
        table_index: tableIdx++,
        table_name: block_id ?? currentHeading ?? noteTitle,
        block_id,
        start_offset: lineOffsets[startLine] + contentOffset,
        end_offset: Math.min(lineOffsets[j], content.length) + contentOffset,
        line_number: startLine + 1
      });

      headingScanFrom = j;
      currentHeading = undefined;
    }

    return tables;
  }

  static findTableByIndex(content: string, tableIndex: number, sections?: readonly SectionCache[]): { start: number; end: number } | null {
    const lines = content.split('\n');
    const lineOffsets = this.buildLineStartOffsets(lines);
    let found = 0;

    if (sections) {
      for (const section of sections) {
        if (section.type !== 'table') continue;
        const { start, end } = section.position;

        if (!this.isHeader(lines, start.line) || start.offset !== lineOffsets[start.line] + start.col
          || end.offset !== lineOffsets[end.line] + end.col || end.col !== lines[end.line]?.replace(/\r$/, '').length) {
          throw new Error('Table positions changed. Wait for indexing and retry.');
        }
      }
    }

    for (const { startLine, endLineExclusive } of this.iterateTables(lines, sections)) {
      if (found === tableIndex) {
        return { start: lineOffsets[startLine], end: Math.min(lineOffsets[endLineExclusive], content.length) };
      }

      found++;
    }

    return null;
  }

  static parseMarkdownTable(tableMd: string): { header: string[]; rows: string[][] } | null {
    const parsed = this.parseMarkdownTableAt(tableMd.split('\n'), 0);

    if (parsed.headers.length === 0) {
      return null;
    }

    return {
      header: parsed.headers,
      rows: parsed.rows,
    };
  }

  static parseMarkdownTableAt(lines: string[], startIndex: number, endLineExclusive = lines.length): ParsedMarkdownTable {
    const tableLines: string[] = [];
    let currentIndex = startIndex;

    while (currentIndex < endLineExclusive && this.isTableRow(lines[currentIndex])) {
      tableLines.push(lines[currentIndex]);
      currentIndex++;
    }

    if (tableLines.length < 2) {
      return { headers: [], rows: [], totalLines: 0, dataStartLine: 0 };
    }

    let headerLineIndex = -1;
    let separatorLineIndex = -1;

    for (let i = 0; i < Math.min(2, tableLines.length); i++) {
      const cells = this.splitTableRow(tableLines[i]);
      const isSeparator = this.isSeparatorCells(cells);

      if (isSeparator) {
        separatorLineIndex = i;
      }
      else if (headerLineIndex === -1 && cells.length > 0) {
        headerLineIndex = i;
      }
    }

    if (headerLineIndex === -1 || separatorLineIndex === -1) {
      return { headers: [], rows: [], totalLines: 0, dataStartLine: 0 };
    }

    const headers = this.splitTableRow(tableLines[headerLineIndex]);
    const rows: string[][] = [];

    for (let i = separatorLineIndex + 1; i < tableLines.length; i++) {
      const cells = this.splitTableRow(tableLines[i]);

      if (cells.length === 0) {
        continue;
      }

      while (cells.length < headers.length) {
        cells.push('');
      }

      if (cells.length > headers.length) {
        cells.splice(headers.length);
      }

      rows.push(cells);
    }

    return {
      headers,
      rows,
      totalLines: tableLines.length,
      dataStartLine: separatorLineIndex + 1,
    };
  }

  private static isTableRow(line: string): boolean {
    return Boolean(line?.includes('|')) && !parseFenceLine(line);
  }

  private static isSeparatorCells(cells: string[]): boolean {
    return cells.length > 0 && cells.every(cell => /^:?-+:?$/.test(cell));
  }

  private static buildLineStartOffsets(lines: string[]): number[] {
    const offsets = new Array<number>(lines.length + 1);
    let offset = 0;

    for (let i = 0; i < lines.length; i++) {
      offsets[i] = offset;
      offset += lines[i].length + 1;
    }

    offsets[lines.length] = offset;

    return offsets;
  }
}
