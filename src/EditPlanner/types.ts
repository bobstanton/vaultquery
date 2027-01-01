import { ContentLocationService } from '../Services/ContentLocationService';
import type { TaskRow, HeadingRow, ListItemRow, LocatedRange, Range, InsertionPoint } from '../Services/ContentLocationService';

export type { TaskRow, HeadingRow, ListItemRow, LocatedRange };

export const INSERT_NEW_LINE = -1;

export type FrontmatterValue = string | number | boolean | null | undefined | Date | FrontmatterValue[] | { [key: string]: FrontmatterValue };

export type ReplaceRangeEdit = {
  type: "replaceRange";
  path: string;
  range: Range;
  text: string;
  reason?: string;
};

export interface TableRowGroup {
  path: string;
  table_index: number;
  line_number?: number | null;
  header: string[];
  rows: Array<Record<string, string>>;
  indexedRows: Array<Record<string, string>>;
}

export interface EntityPlannerContext {
  content: string;
  path: string;
  warnings: string[];
}

export interface EntityPlanResult {
  edits: ReplaceRangeEdit[];
  warnings: string[];
}

export interface LineEntityPlannerOptions<T extends { line_number?: number | null; block_id?: string | null }> {
  entityName: string;
  insertAtLineReason: string;
  insertNewReason: string;
  updateReason: string;
  deleteReason: string;
  locate: (row: T, deleting: boolean) => LocatedRange;
  missingMessage: (row: T, action: string, reason: string) => string;
  emit: (row: T, existing?: string) => string;
  findNewInsertionPoint: () => InsertionPoint;
}

export function validateLineNumberBatch<T extends { line_number?: number | null }>(items: readonly T[], entityName: string, warnings: string[]): number {
  const lineNumbers = items.map(x => x.line_number ?? 0).sort((a, b) => a - b);
  const minLineNumber = lineNumbers[0];
  const maxLineNumber = lineNumbers[lineNumbers.length - 1];
  const isConsecutive = (maxLineNumber - minLineNumber) <= (items.length - 1);

  if (!isConsecutive) {
    warnings.push(`Non-consecutive line numbers detected (${minLineNumber} to ${maxLineNumber} for ${items.length} ${entityName}). Use consecutive line numbers like +1, +2, +3 for batch inserts.`);
  }

  return minLineNumber;
}

export function pushInsertionEdit(edits: ReplaceRangeEdit[], ctx: EntityPlannerContext, insertionPoint: InsertionPoint, text: string, reason: string): void {
  const prefix = insertionPoint.needsNewlineBefore ? '\n' : '';
  const suffix = insertionPoint.needsNewlineAfter ? '\n' : '';

  edits.push({
    type: "replaceRange",
    path: ctx.path,
    range: { start: insertionPoint.offset, end: insertionPoint.offset },
    text: prefix + text + suffix,
    reason
  });
}

export function planLineEntityEdits<T extends { line_number?: number | null; start_offset?: number | null; end_offset?: number | null; block_id?: string | null }>(
  ctx: EntityPlannerContext,
  rows: T[],
  rowsToDelete: T[],
  options: LineEntityPlannerOptions<T>
): EntityPlanResult {
  const edits: ReplaceRangeEdit[] = [];
  const warnings: string[] = [];
  const newRows: T[] = [];
  const rowsWithLineNumber: T[] = [];

  for (const row of rows) {
    if (row.line_number === INSERT_NEW_LINE) {
      newRows.push(row);
      continue;
    }

    if (row.line_number != null && row.line_number > 0 && row.start_offset == null && row.end_offset == null && !row.block_id) {
      rowsWithLineNumber.push(row);
      continue;
    }

    const loc = options.locate(row, false);

    if (loc.kind === "miss") {
      warnings.push(options.missingMessage(row, '', loc.reason));
      continue;
    }

    const existing = ctx.content.slice(loc.range.start, loc.range.end);
    const following = row.block_id && ctx.content.slice(loc.range.end).match(/^\r?\n([^\r\n]*)/);
    const separate = following && ContentLocationService.standaloneBlockId(following[1]) === row.block_id;
    const next = options.emit(separate ? { ...row, block_id: null } : row, existing);

    if (next !== existing) {
      edits.push({ type: "replaceRange", path: ctx.path, range: loc.range, text: next, reason: options.updateReason });
    }
  }

  if (rowsWithLineNumber.length > 0) {
    rowsWithLineNumber.sort((a, b) => (a.line_number ?? 0) - (b.line_number ?? 0));
    const minLineNumber = validateLineNumberBatch(rowsWithLineNumber, options.entityName, warnings);
    const insertionPoint = ContentLocationService.findInsertionPointAtLine(ctx.content, minLineNumber);
    const combinedText = rowsWithLineNumber.map(row => options.emit(row)).join('\n');

    pushInsertionEdit(edits, ctx, insertionPoint, combinedText, options.insertAtLineReason);
  }

  if (newRows.length > 0) {
    const newText = newRows.map(row => options.emit(row)).join('\n');

    pushInsertionEdit(edits, ctx, options.findNewInsertionPoint(), newText, options.insertNewReason);
  }

  for (const row of rowsToDelete) {
    const loc = options.locate(row, true);

    if (loc.kind === "miss") {
      warnings.push(options.missingMessage(row, ' to delete', loc.reason));
      continue;
    }

    const deleteRange = ContentLocationService.expandRangeToIncludeNewline(ctx.content, loc.range);

    edits.push({
      type: "replaceRange",
      path: ctx.path,
      range: deleteRange,
      text: "",
      reason: options.deleteReason
    });
  }

  return { edits, warnings };
}

export function getBlockIdSuffix(blockId?: string | null, existing?: string): string {
  const id = blockId ?? (existing && ContentLocationService.extractBlockId([existing], 0));

  return id ? ` ^${id}` : '';
}
