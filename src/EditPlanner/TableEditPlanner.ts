import { markdownTable } from 'markdown-table';
import type { SectionCache } from 'obsidian';
import { ContentLocationService } from '../Services/ContentLocationService';
import { MarkdownTableUtils } from '../utils/MarkdownTableUtils';
import { FilePreviewStaleError } from '../WriteSync/FileWriteTypes';
import { pushInsertionEdit } from './types';
import type { ReplaceRangeEdit, EntityPlannerContext, TableRowGroup } from './types';

export class TableEditPlanner {
  public planTableEdit(ctx: EntityPlannerContext, table: TableRowGroup, sections?: readonly SectionCache[]): ReplaceRangeEdit | null {
    const { table_index, indexedRows, line_number, rows } = table;
    const range = MarkdownTableUtils.findTableByIndex(ctx.content, table_index, sections);
    const stale = () => new FilePreviewStaleError(`Table ${table_index} in ${ctx.path} differs from the index. Wait for indexing and retry.`);

    if (!range) {
      if (indexedRows.length || (sections && MarkdownTableUtils.findTableByIndex(ctx.content, table_index))) throw stale();
      if (!rows.length) return null;
      MarkdownTableUtils.assertUniqueHeaders(table.header, ctx.path);

      const insertionPoint = line_number != null && line_number > 0
        ? ContentLocationService.findInsertionPointAtLine(ctx.content, line_number)
        : ContentLocationService.findEndInsertionPoint(ctx.content);
      const edits: ReplaceRangeEdit[] = [];

      pushInsertionEdit(edits, ctx, insertionPoint, this.buildMarkdownTable(table.header, rows), 'create new table');

      return edits[0];
    }

    const existing = MarkdownTableUtils.parseMarkdownTable(ctx.content.slice(range.start, range.end));

    if (existing) MarkdownTableUtils.assertUniqueHeaders(existing.header, ctx.path);

    if (!existing || existing.rows.length !== indexedRows.length
      || existing.rows.some((row, i) => existing.header.some((column, j) => row[j] !== (indexedRows[i][column] ?? '')))) {
      throw stale();
    }

    const header = [...new Set([...existing.header, ...table.header])];
    const text = this.buildMarkdownTable(header, rows) + '\n';

    return { type: 'replaceRange', path: ctx.path, range, text, reason: 'rewrite table' };
  }

  public buildMarkdownTable(header: string[], rows: Array<Record<string, string>>): string {
    const tableData = [
      header.map(h => MarkdownTableUtils.escapeTableCell(h)),
      ...rows.map(row => header.map(h => MarkdownTableUtils.escapeTableCell(row[h] ?? '')))
    ];

    return markdownTable(tableData);
  }
}
