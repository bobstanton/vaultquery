import { ContentLocationService } from '../Services/ContentLocationService';
import { extractTaskMetadata, TASK_PRIORITY_EMOJIS, TASK_DATE_REGEXES, TASK_RECURRENCE_TERMINATORS, TASK_ON_COMPLETION_REGEX, TASK_ID_REGEX, TASK_DEPENDS_ON_REGEX, TASK_TAGS_REGEX } from '../utils/TaskMetadataParser';
import type { TaskRow, EntityPlanResult, EntityPlannerContext } from './types';
import { getBlockIdSuffix, planLineEntityEdits } from './types';

function globalStrip(re: RegExp): RegExp {
  return new RegExp(re.source, `g${re.flags}`);
}

const TASK_TEXT_STRIP_PATTERNS: readonly RegExp[] = [
  new RegExp(TASK_PRIORITY_EMOJIS.map(({ emoji }) => emoji).join('|'), 'g'),
  globalStrip(TASK_DATE_REGEXES.createdDate),
  globalStrip(TASK_DATE_REGEXES.scheduledDate),
  globalStrip(TASK_DATE_REGEXES.startDate),
  globalStrip(TASK_DATE_REGEXES.dueDate),
  globalStrip(TASK_DATE_REGEXES.doneDate),
  globalStrip(TASK_DATE_REGEXES.canceledDate),
  new RegExp(`🔁\\s*[^${TASK_RECURRENCE_TERMINATORS}]*`, 'gu'),
  globalStrip(TASK_ON_COMPLETION_REGEX),
  globalStrip(TASK_ID_REGEX),
  globalStrip(TASK_DEPENDS_ON_REGEX),
  TASK_TAGS_REGEX,
];

export class TaskEditPlanner {
  public constructor(private readonly contentLocationService: ContentLocationService) {}

  public planTaskEdits(ctx: EntityPlannerContext, tasks: TaskRow[], tasksToDelete: TaskRow[]): EntityPlanResult {
    return planLineEntityEdits(ctx, tasks, tasksToDelete, {
      entityName: 'tasks',
      insertAtLineReason: 'insert tasks at specified line',
      insertNewReason: 'insert new tasks',
      updateReason: 'update task',
      deleteReason: 'delete task',
      locate: row => this.contentLocationService.locateTask(ctx.content, row),
      missingMessage: (row, action, reason) => `${ctx.path}: task ${row.id}${action} - ${reason}`,
      emit: (row, existing) => this.emitTaskLine(row, !!row.completed, existing),
      findNewInsertionPoint: () => this.contentLocationService.findTaskInsertionPoint(ctx.content),
    });
  }

  public static getTaskCheckbox(status: TaskRow['status'], completed: boolean): string {
    const requested = status ? ContentLocationService.statusToCheckbox(status) : completed ? 'x' : ' ';

    if (requested === null) throw new Error(`Unknown task status "${status}".`);

    return requested === ' ' && completed ? 'x' : requested;
  }

  public emitTaskLine(base: TaskRow, completed: boolean, existing?: string): string {
    const style = existing && ContentLocationService.parseTaskLine(existing);
    const prefix = style ? style.indent + style.bullet + style.markerSpacing : '- ';
    const spacing = style && style.spacing ? style.spacing : ' ';

    const checkbox = TaskEditPlanner.getTaskCheckbox(base.status, completed);
    const box = `[${checkbox}]`;

    return `${prefix}${box}${spacing}${TaskEditPlanner.taskBody(base, checkbox, existing)}`;
  }

  public static replaceTaskText(existing: string, task_text: string, checkbox: string): string {
    const metadata = extractTaskMetadata(existing.replace(/\s+\^[\w-]+\s*$/, ''));

    return this.taskBody({
      task_text, priority: metadata.priority, tags: metadata.tags, recurrence: metadata.recurrence,
      created_date: metadata.createdDate, scheduled_date: metadata.scheduledDate, start_date: metadata.startDate,
      due_date: metadata.dueDate, done_date: metadata.doneDate, cancelled_date: metadata.canceledDate,
      on_completion: metadata.onCompletion, task_id: metadata.taskId, depends_on: metadata.dependsOn,
    }, checkbox.toLowerCase(), existing);
  }

  private static taskBody(base: Partial<TaskRow>, checkbox: string, existing?: string): string {
    const blockIdSuffix = getBlockIdSuffix(base.block_id, existing);
    let text = base.task_text ?? "";

    for (const pattern of TASK_TEXT_STRIP_PATTERNS) {
      text = text.replace(pattern, '');
    }

    text = text.replace(/\s+\^[\w-]+\s*$/, '');
    text = text.trim();

    const parts: string[] = [text];

    if (base.created_date) parts.push(`➕ ${base.created_date}`);
    if (base.scheduled_date) parts.push(`⏳ ${base.scheduled_date}`);
    if (base.start_date) parts.push(`🛫 ${base.start_date}`);
    if (base.due_date) parts.push(`📅 ${base.due_date}`);
    if (base.done_date && checkbox === 'x') parts.push(`✅ ${base.done_date}`);
    if (base.cancelled_date && checkbox === '-') parts.push(`❌ ${base.cancelled_date}`);
    if (base.recurrence) parts.push(`🔁 ${base.recurrence}`);
    if (base.on_completion) parts.push(`🏁 ${base.on_completion}`);

    if (base.priority) {
      const priority = base.priority.toLowerCase();
      const emoji = TASK_PRIORITY_EMOJIS.find(p => p.priority === priority)?.emoji ?? '';

      if (emoji) parts.push(emoji);
    }

    if (base.task_id) parts.push(`🆔 ${base.task_id}`);
    if (base.depends_on) parts.push(`⛔ ${base.depends_on}`);

    if (base.tags) {
      const tagStr = base.tags.trim();

      if (tagStr) {
        const formattedTags = tagStr.split(/\s+/)
          .map(tag => tag.startsWith('#') ? tag : `#${tag}`)
          .join(' ');

        parts.push(formattedTags);
      }
    }

    const fullText = parts.filter(p => p).join(' ');

    return fullText + blockIdSuffix;
  }
}
