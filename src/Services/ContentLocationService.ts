import { App, TFile, MetadataCache, normalizePath } from 'obsidian';
import { escapeRegex } from '../utils/StringUtils';
import { computeAnchorHash, computeContextKey } from '../utils/AnchorHash';
import type { TaskMetadataFields } from '../types';

export type Range = { start: number; end: number };

export type LocatedRange = { kind: 'ok'; range: Range } | { kind: 'miss'; reason: string };

export interface InsertionPoint {
  offset: number;
  needsNewlineBefore: boolean;
  needsNewlineAfter: boolean;
}

export interface TaskRow extends Partial<TaskMetadataFields> {
  id: number;
  path: string;
  task_text: string;
  completed: 0 | 1;
  status?: string | null;
  line_number?: number | null;
}

export interface HeadingRow {
  id?: number;
  path: string;
  level: number;
  line_number?: number | null;
  heading_text: string;
  original?: { level: number; heading_text: string };
  block_id?: string | null;
  start_offset?: number | null;
  end_offset?: number | null;
  anchor_hash?: string | null;
}

export interface ListItemRow {
  id: number;
  path: string;
  list_index: number;
  item_index: number;
  parent_index?: number | null;
  content: string;
  list_type: 'bullet' | 'number';
  indent_level: number;
  line_number?: number | null;
  block_id?: string | null;
  start_offset?: number | null;
  end_offset?: number | null;
  anchor_hash?: string | null;
}

interface StableLocationRow {
  path: string;
  block_id?: string | null;
  start_offset?: number | null;
  end_offset?: number | null;
  anchor_hash?: string | null;
}

const TASK_STATUS_MAP: ReadonlyMap<string, { completed: boolean; status: string }> = new Map([
  ['x', { completed: true, status: 'DONE' }],
  ['/', { completed: false, status: 'IN_PROGRESS' }],
  ['-', { completed: false, status: 'CANCELLED' }],
]);

const DEFAULT_TASK_STATUS_ENTRY = { completed: false, status: 'TODO' };

const DEFAULT_STATUS_CHECKBOX = ' ';

const STATUS_CHECKBOX_MAP: ReadonlyMap<string, string> = new Map([
  ...Array.from(TASK_STATUS_MAP, ([checkbox, entry]) => [entry.status, checkbox] as const),
  [DEFAULT_TASK_STATUS_ENTRY.status, DEFAULT_STATUS_CHECKBOX],
]);

const TASK_LINE = /^([ \t]*(?:>[ \t]*)*)([-*+]|\d{1,9}[.)])([ \t]+)\[([^\]])\]([ \t]*)(.*)$/;
const BLOCK_ID = /(?:^|[ \t]+)\^([\w-]+)\s*$/;

export class ContentLocationService {
  public constructor(private app: App, private metadataCache: MetadataCache) {}

  public static getTaskStatus(checkbox: string): { completed: boolean; status: string } {
    return TASK_STATUS_MAP.get(checkbox.toLowerCase()) ?? DEFAULT_TASK_STATUS_ENTRY;
  }

  public static statusToCheckbox(status: string): string | null {
    return STATUS_CHECKBOX_MAP.get(status.toUpperCase()) ?? null;
  }

  public static stripBlockId(text: string): string {
    return text.replace(BLOCK_ID, '');
  }

  public static standaloneBlockId(line?: string): string | undefined {
    return line?.match(/^\s*\^([\w-]+)\s*$/)?.[1];
  }

  /**
   * Extract block ID from a line or the following line.
   * Block IDs are in the format ^block-id at the end of a line or on a line by itself.
   */
  public static extractBlockId(lines: string[], lineIndex: number, lineContent?: string): string | undefined {
    const line = lineContent ?? lines[lineIndex] ?? '';

    const inlineMatch = line.match(BLOCK_ID);

    if (inlineMatch) {
      return inlineMatch[1];
    }

    return ContentLocationService.standaloneBlockId(lines[lineIndex + 1]);
  }

  /**
   * Compute a content-based hash for identifying an item across reindexing.
   * Uses surrounding context (prev/current/next lines) rather than position,
   * so moving an item doesn't change its identity.
   */
  public static computeAnchorHash(lineIndex: number, lines: string[], occurrence: number = 0): string {
    return computeAnchorHash(lineIndex, lines, occurrence);
  }

  /**
   * Compute the context key used to track occurrences (before adding occurrence number).
   */
  public static computeContextKey(lineIndex: number, lines: string[]): string {
    return computeContextKey(lineIndex, lines);
  }

  public static getLineOffsets(content: string, lineIndex: number): Range {
    if (lineIndex < 0) return { start: 0, end: 0 };

    const start = ContentLocationService.getLineStartOffset(content, lineIndex);
    const nextNewline = content.indexOf('\n', start);
    const end = nextNewline === -1 ? content.length : nextNewline;

    return { start, end: end > start && content[end - 1] === '\r' ? end - 1 : end };
  }

  public rangeFromBlockId(path: string, blockId: string): Range | null {
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));

    if (!(file instanceof TFile)) return null;

    const cache = this.metadataCache.getFileCache(file);
    const block = cache?.blocks?.[blockId];

    if (!block) return null;

    return {
      start: block.position.start.offset,
      end: block.position.end.offset
    };
  }

  public locateTask(content: string, row: TaskRow): LocatedRange {
    const stableRange = this.locateByStableReferences(content, row, ContentLocationService.looksLikeTask);

    if (stableRange) {
      return { kind: "ok", range: stableRange };
    }

    const fuzzyResult = this.fuzzyTaskInSection(content, row);

    if (fuzzyResult) {
      return { kind: "ok", range: fuzzyResult };
    }

    return { kind: "miss", reason: "Unable to locate task safely" };
  }

  public locateHeading(content: string, row: HeadingRow): LocatedRange {
    const stableRange = this.locateByStableReferences(content, row, ContentLocationService.looksLikeHeading);

    if (stableRange) {
      return { kind: "ok", range: stableRange };
    }

    const original = row.original ?? row;
    const level = Math.max(1, Math.min(6, original.level || 1));
    const escapedText = escapeRegex(original.heading_text);
    const re = new RegExp(`^#{${level}}[ \\t]+${escapedText}(?:[ \\t]+#+)?(?:[ \\t]+\\{#.*\\})?[ \\t]*$`, "gm");
    const match = re.exec(content);

    if (match) {
      if (re.test(content)) return { kind: "miss", reason: "Multiple headings match" };

      return { kind: "ok", range: { start: match.index, end: match.index + match[0].length } };
    }

    return { kind: "miss", reason: "Unable to locate heading" };
  }

  public static listItemEnd(content: string, start: number, end: number): number {
    const range = content.slice(start, end);
    const next = range.search(/\r?\n[ \t]*(?:[-*+]|\d+[.)])[ \t]+/);

    return start + (next === -1 ? range : range.slice(0, next)).replace(/(?:\r?\n[ \t]*)+\r?$/, '').length;
  }

  public locateListItem(content: string, row: ListItemRow, deleting = true): LocatedRange {
    const stableRange = this.locateByStableReferences(content, row, ContentLocationService.looksLikeListItem);

    if (stableRange) {
      const { start: marker, end } = stableRange;
      const lineStart = content.lastIndexOf('\n', marker - 1) + 1;
      const start = /^[ \t]*$/.test(content.slice(lineStart, marker)) ? lineStart : marker;
      const newline = content.indexOf('\n', start);
      const firstLineEnd = newline < 0 ? end : Math.min(end, newline - Number(content[newline - 1] === '\r'));

      return { kind: "ok", range: { start, end: deleting ? ContentLocationService.listItemEnd(content, start, end) : firstLineEnd } };
    }

    return { kind: "miss", reason: "Unable to locate list item" };
  }

  private locateByStableReferences(content: string, row: StableLocationRow, isExpectedLine: (slice: string) => boolean): Range | null {
    if (row.block_id) {
      const range = this.rangeFromBlockId(row.path, row.block_id);

      if (this.rangeMatches(content, range, isExpectedLine)) {
        return range;
      }
    }

    if (row.start_offset != null && row.end_offset != null && ContentLocationService.isValidRange(content, row.start_offset, row.end_offset)) {
      const range = { start: row.start_offset, end: row.end_offset };

      if (this.rangeMatches(content, range, isExpectedLine)) {
        return range;
      }
    }

    if (row.anchor_hash) {
      const range = this.searchByAnchorHash(content, row.anchor_hash, row.path);

      if (this.rangeMatches(content, range, isExpectedLine)) {
        return range;
      }
    }

    return null;
  }

  private rangeMatches(content: string, range: Range | null, isExpectedLine: (slice: string) => boolean): range is Range {
    return Boolean(range && isExpectedLine(content.slice(range.start, range.end)));
  }

  public static isValidRange(content: string, start?: number | null, end?: number | null): boolean {
    if (start == null || end == null) return false;
    if (start < 0 || end < 0) return false;
    if (start >= end) return false;
    if (end > content.length) return false;

    return true;
  }

  public static parseTaskLine(line: string): { indent: string; bullet: string; markerSpacing: string; checkbox: string; spacing: string; text: string } | null {
    const match = line.match(TASK_LINE);
    const bullet = match?.[2];

    return match && bullet ? { indent: match[1], bullet, markerSpacing: match[3], checkbox: match[4], spacing: match[5], text: match[6] } : null;
  }

  public static looksLikeTask(this: void, slice: string): boolean {
    return TASK_LINE.test(slice);
  }

  public static looksLikeHeading(this: void, slice: string): boolean {
    return /^#{1,6}\s+/.test(slice);
  }

  public static looksLikeListItem(this: void, slice: string): boolean {
    // Match bullet lists (-, *, +) or numbered lists (1., 2), etc.)
    // Exclude task items (those have [x] or any other checkbox state)
    return /^\s*(?:[-*+]|\d+[.)])\s+(?!\[[^\]]\])/.test(slice);
  }

  public static nextAnchorHash(counts: Map<string, number>, line: number, lines: string[]): string {
    const key = computeContextKey(line, lines);
    const occurrence = counts.get(key) ?? 0;

    counts.set(key, occurrence + 1);

    return computeAnchorHash(line, lines, occurrence);
  }

  public searchByAnchorHash(content: string, targetHash: string, path?: string): Range | null {
    const lines = content.split('\n');
    const counts = new Map<string, number>();
    const cache = path ? this.metadataCache.getCache?.(path) : undefined;
    const candidates = cache && new Set([...(cache.listItems ?? []), ...(cache.headings ?? [])].map(item => item.position.start.line));

    for (let i = 0; i < lines.length; i++) {
      if (candidates && !candidates.has(i)) continue;

      if (ContentLocationService.nextAnchorHash(counts, i, lines) === targetHash) {
        return ContentLocationService.getLineOffsets(content, i);
      }
    }

    return null;
  }

  private fuzzyTaskInSection(content: string, row: TaskRow): Range | null {
    const normalized = ContentLocationService.normalizeText(row.task_text ?? "");
    let best: { start: number; end: number; score: number } | null = null;

    for (const match of content.matchAll(/[^\r\n]+/g)) {
      const task = ContentLocationService.parseTaskLine(match[0]);

      if (!task) continue;

      const score = ContentLocationService.jaccardWordSetSimilarity(ContentLocationService.normalizeText(task.text), normalized);

      if (score > (best?.score ?? 0)) {
        best = { start: match.index, end: match.index + match[0].length, score };
      }
    }

    if (best && best.score >= 0.6) {
      return { start: best.start, end: best.end };
    }

    return null;
  }

  private static normalizeText(s: string): string {
    return s.trim().toLowerCase().replace(/\s+/g, " ").replace(/[^\p{L}\p{N}\s]/gu, "");
  }

  /** Jaccard similarity of the two strings' word sets (|A ∩ B| / |A ∪ B|). */
  private static jaccardWordSetSimilarity(a: string, b: string): number {
    const A = new Set(a.split(" ").filter(Boolean));
    const B = new Set(b.split(" ").filter(Boolean));
    const inter = new Set([...A].filter(x => B.has(x))).size;
    const union = new Set([...A, ...B]).size || 1;

    return inter / union;
  }

  public static getLineStartOffset(content: string, lineIndex: number): number {
    if (lineIndex <= 0) return 0;
    let pos = 0, line = 0;

    while (line < lineIndex && pos !== -1) {
      pos = content.indexOf('\n', pos);
      if (pos === -1) return content.length;
      pos += 1; line++;
    }

    return pos === -1 ? content.length : pos;
  }

  public static getLineEndOffset(content: string, lineIndex: number): number {
    const start = ContentLocationService.getLineStartOffset(content, lineIndex);
    const end = content.indexOf('\n', start);

    return end === -1 ? content.length : end;
  }

  public static expandRangeToIncludeNewline(content: string, range: Range): Range {
    // If the character after the range is a newline, include it in the deletion
    // to avoid leaving blank lines behind.
    if (content.startsWith('\r\n', range.end)) return { start: range.start, end: range.end + 2 };

    if (range.end < content.length && content[range.end] === '\n') {
      return { start: range.start, end: range.end + 1 };
    }

    // If deleting at end of file, check if there's a leading newline we should remove instead
    if (range.start > 0 && content[range.start - 1] === '\n') {
      return { start: range.start - (content[range.start - 2] === '\r' ? 2 : 1), end: range.end };
    }

    return range;
  }

  public static findInsertionPointAtLine(content: string, lineNumber: number): InsertionPoint {
    const lines = content.split('\n');
    const targetLineIndex = lineNumber - 1;

    if (targetLineIndex >= lines.length) {
      return ContentLocationService.findEndInsertionPoint(content);
    }

    if (targetLineIndex <= 0) {
      return {
        offset: 0,
        needsNewlineBefore: false,
        needsNewlineAfter: true
      };
    }

    const offset = ContentLocationService.getLineStartOffset(content, targetLineIndex);

    return {
      offset,
      needsNewlineBefore: false,
      needsNewlineAfter: true
    };
  }

  public findTaskInsertionPoint(content: string): InsertionPoint {
    const lines = content.split('\n');

    let lastTaskLineIndex = -1;

    for (let i = lines.length - 1; i >= 0; i--) {
      if (ContentLocationService.looksLikeTask(lines[i].replace(/\r$/, ''))) {
        lastTaskLineIndex = i + (ContentLocationService.standaloneBlockId(lines[i + 1]) ? 1 : 0);
        break;
      }
    }

    if (lastTaskLineIndex >= 0) {
      return ContentLocationService.insertAfterLine(content, lastTaskLineIndex);
    }

    return ContentLocationService.findEndInsertionPoint(content);
  }

  public async findListItemInsertionPoint(content: string, path: string, listIndex: number, queryListItemsByListIndex: (path: string, listIndex: number) => Promise<Array<{ line_number: number | null; item_index: number }>>): Promise<InsertionPoint> {
    const lines = content.split('\n');
    const existingItems = await queryListItemsByListIndex(path, listIndex);
    const lastItem = existingItems
      .filter(item => item.line_number != null && item.line_number > 0)
      .sort((a, b) => (b.line_number ?? 0) - (a.line_number ?? 0))[0];

    if (lastItem?.line_number) {
      const lineIndex = lastItem.line_number - 1;

      if (lineIndex < lines.length) {
        return ContentLocationService.insertAfterLine(content, lineIndex);
      }
    }

    return ContentLocationService.findEndInsertionPoint(content);
  }

  public static findEndInsertionPoint(content: string): InsertionPoint {
    const endsWithNewline = content.endsWith('\n');

    return {
      offset: content.length,
      needsNewlineBefore: !endsWithNewline,
      needsNewlineAfter: false
    };
  }

  private static insertAfterLine(content: string, lineIndex: number): InsertionPoint {
    return {
      offset: ContentLocationService.getLineEndOffset(content, lineIndex),
      needsNewlineBefore: true,
      needsNewlineAfter: false
    };
  }
}
