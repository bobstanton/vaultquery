import { ContentLocationService } from '../Services/ContentLocationService';
import { extractTaskMetadata, mapTaskText, TASK_PRIORITY_EMOJIS, TASK_DATE_REGEXES, TASK_RECURRENCE_TERMINATORS, TASK_ON_COMPLETION_REGEX, TASK_ID_REGEX, TASK_DEPENDS_ON_REGEX, TASK_TAGS_REGEX } from '../utils/TaskMetadataParser';
import type { TaskRow, EntityPlanResult, EntityPlannerContext } from './types';
import { getBlockIdSuffix, planLineEntityEdits } from './types';

function globalStrip(re: RegExp): RegExp {
  return new RegExp(re.source, `g${re.flags}`);
}

const metadataPatterns = [
  ['created_date', globalStrip(TASK_DATE_REGEXES.createdDate)],
  ['scheduled_date', globalStrip(TASK_DATE_REGEXES.scheduledDate)],
  ['start_date', globalStrip(TASK_DATE_REGEXES.startDate)],
  ['due_date', globalStrip(TASK_DATE_REGEXES.dueDate)],
  ['done_date', globalStrip(TASK_DATE_REGEXES.doneDate)],
  ['cancelled_date', globalStrip(TASK_DATE_REGEXES.canceledDate)],
  ['recurrence', new RegExp(`🔁\\s*[^${TASK_RECURRENCE_TERMINATORS}]*`, 'gu')],
  ['on_completion', globalStrip(TASK_ON_COMPLETION_REGEX)],
  ['priority', new RegExp(TASK_PRIORITY_EMOJIS.map(({ emoji }) => emoji).join('|'), 'g')],
  ['task_id', globalStrip(TASK_ID_REGEX)],
  ['depends_on', globalStrip(TASK_DEPENDS_ON_REGEX)],
  ['tags', TASK_TAGS_REGEX],
] as const;

function inlineFields(text: string) {
  const m = extractTaskMetadata(ContentLocationService.stripBlockId(text));

  return {
    priority: m.priority, tags: m.tags, recurrence: m.recurrence,
    created_date: m.createdDate, scheduled_date: m.scheduledDate, start_date: m.startDate,
    due_date: m.dueDate, done_date: m.doneDate, cancelled_date: m.canceledDate,
    on_completion: m.onCompletion, task_id: m.taskId, depends_on: m.dependsOn,
  };
}

function statusText(text: string, checkbox: string): string {
  return mapTaskText(text, plain => {
    if (checkbox.toLowerCase() !== 'x') plain = plain.replace(new RegExp('[ \\t]?' + TASK_DATE_REGEXES.doneDate.source, 'g'), '');
    if (checkbox !== '-') plain = plain.replace(new RegExp('[ \\t]?' + TASK_DATE_REGEXES.canceledDate.source, 'g'), '');

    return plain;
  });
}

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
    const style = existing ? ContentLocationService.parseTaskLine(existing) : null;
    const requested = TaskEditPlanner.getTaskCheckbox(base.status, completed);
    const checkbox = style && ContentLocationService.getTaskStatus(style.checkbox).status === base.status && !completed
      ? style.checkbox : requested;

    return TaskEditPlanner.renderLine(style, checkbox, base, existing);
  }

  public static renderLine(style: ReturnType<typeof ContentLocationService.parseTaskLine>, checkbox: string, row: Partial<TaskRow>, existing?: string): string {
    const prefix = style ? style.indent + style.bullet + style.markerSpacing : '- ';
    const rendered = this.taskBody(row, checkbox, existing, style?.text);
    const body = style && style.checkbox !== checkbox ? statusText(rendered, checkbox) : rendered;
    const spacing = style && (body === style.text || !body) ? style.spacing : style?.spacing || ' ';

    return prefix + '[' + checkbox + ']' + spacing + body;
  }

  public static updateLine(style: NonNullable<ReturnType<typeof ContentLocationService.parseTaskLine>>, checkbox: string, text: string | null): string {
    return this.renderLine(style, checkbox, { task_text: text ?? ContentLocationService.stripBlockId(style.text).trim(), ...inlineFields(style.text) }, style.text);
  }

  private static taskBody(row: Partial<TaskRow>, checkbox: string, existing?: string, original?: string): string {
    const base = { ...row };
    const previous = inlineFields(original ?? '');
    const blockIdSuffix = getBlockIdSuffix(base.block_id, existing ?? base.task_text ?? undefined);
    const sameText = original !== undefined && ContentLocationService.stripBlockId(original).trim() === base.task_text;
    let text = base.task_text ?? '';
    const remove: RegExp[] = [];

    for (const [field, pattern] of metadataPatterns) {
      if (sameText && (base[field] ?? undefined) === previous[field]) {
        delete base[field];
      } else if (base[field] != null || previous[field] !== undefined) {
        remove.push(pattern);
      }
    }

    if (original === undefined && !remove.length && !base.block_id) return text;
    if (sameText && !remove.length && (!base.block_id || base.block_id === ContentLocationService.extractBlockId([original], 0))) return original;
    if (remove.length) text = mapTaskText(text, plain => remove.reduce((part, pattern) => part.replace(pattern, ''), plain));
    if (checkbox.toLowerCase() !== 'x') delete base.done_date;
    if (checkbox !== '-') delete base.cancelled_date;
    text = ContentLocationService.stripBlockId(text).trim();

    const parts: string[] = [text];

    if (base.created_date) parts.push(`➕ ${base.created_date}`);
    if (base.scheduled_date) parts.push(`⏳ ${base.scheduled_date}`);
    if (base.start_date) parts.push(`🛫 ${base.start_date}`);
    if (base.due_date) parts.push(`📅 ${base.due_date}`);
    if (base.done_date) parts.push(`✅ ${base.done_date}`);
    if (base.cancelled_date) parts.push(`❌ ${base.cancelled_date}`);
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
