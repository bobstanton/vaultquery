import { ContentLocationService } from '../Services/ContentLocationService';
import type { HeadingRow, EntityPlanResult, EntityPlannerContext } from './types';
import { getBlockIdSuffix, planLineEntityEdits } from './types';

export class HeadingEditPlanner {
  public constructor(private readonly contentLocationService: ContentLocationService) {}

  public planHeadingEdits(ctx: EntityPlannerContext, headings: HeadingRow[], headingsToDelete: HeadingRow[]): EntityPlanResult {
    return planLineEntityEdits(ctx, headings, headingsToDelete, {
      entityName: 'headings',
      insertAtLineReason: 'insert headings at specified line',
      insertNewReason: 'insert new headings',
      updateReason: 'rename heading',
      deleteReason: 'delete heading',
      locate: row => this.contentLocationService.locateHeading(ctx.content, row),
      missingMessage: (row, action, reason) => `${ctx.path}: heading "${row.heading_text}"${action} - ${reason}`,
      emit: (row, existing) => this.emitHeadingLine(row, existing),
      findNewInsertionPoint: () => ContentLocationService.findEndInsertionPoint(ctx.content),
    });
  }

  public emitHeadingLine(row: HeadingRow, existing?: string): string {
    const fence = '#'.repeat(Math.max(1, Math.min(6, row.level || 1)));
    const stripId = (text: string) => text.replace(/\s+\^[\w-]+\s*$/, '');
    const suffix = stripId(existing ?? '').match(/(\s+#+)?(\s+\{#.*\})?\s*$/)?.[0] ?? '';
    const text = stripId(row.heading_text);
    const blockIdSuffix = getBlockIdSuffix(row.block_id, existing ?? row.heading_text);

    return `${fence} ${text}${text.endsWith(suffix) ? '' : suffix}${blockIdSuffix}`.trimEnd();
  }
}
