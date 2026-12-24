import { TASK_PRIORITY_EMOJIS } from '../utils/TaskMetadataParser';
import { updatedColumns } from '../utils/SQLParsingUtils';

export type FieldEditor = 'text' | 'number' | 'checkbox' | 'date' | 'datetime-local' | 'tags' | 'tag-list' | 'links' | 'multiline' | readonly string[];
export interface FieldRules {
  keys: string[];
  fields: Record<string, FieldEditor>;
  sql?: string[];
  insert?: string[];
  form?: {
    target: 'note' | 'task';
    required: string[];
    defaults: Record<string, string>;
    exclude?: string[];
  };
}

const note: FieldRules = {
  form: { target: 'note', required: ['path'], defaults: {}, exclude: ['title'] },
  keys: ['path'], fields: { title: 'text', content: 'multiline' }, sql: ['modified'],
};
const task: FieldRules = {
  form: { target: 'task', required: ['path', 'task_text'], defaults: { status: 'TODO' } },
  keys: ['path', 'id'],
  fields: {
    task_text: 'text', status: ['TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED'],
    priority: ['', ...TASK_PRIORITY_EMOJIS.map(item => item.priority)],
    due_date: 'date', scheduled_date: 'date', start_date: 'date', created_date: 'date', done_date: 'date', cancelled_date: 'date',
    recurrence: 'text', on_completion: 'text', tags: 'tags', task_id: 'text', depends_on: 'text',
  },
  sql: ['block_id'], insert: ['line_number', 'section_heading'],
};
const heading: FieldRules = { keys: ['path', 'id'], fields: { heading_text: 'text', level: ['1','2','3','4','5','6'] }, sql: ['block_id'], insert: ['line_number'] };
const list: FieldRules = { keys: ['path', 'id'], fields: { content: 'text' }, sql: ['block_id'], insert: ['line_number','list_type','indent_level','list_index','item_index','parent_index'] };
const rules = new Map<string, FieldRules>([
  ['notes', note], ['notes_with_properties', note],
  ['properties', { keys: ['path','key','array_index'], fields: { key: 'text', value: 'text' }, sql: ['value_type'], insert: ['array_index'] }],
  ['tasks', task], ['tasks_view', { ...task, sql: [], insert: [...task.insert ?? [], 'block_id'] }],
  ['headings', heading], ['headings_view', { ...heading, keys: ['path','line_number'], sql: [], insert: ['line_number','block_id'] }],
  ['list_items', list], ['list_items_view', { ...list, sql: [], insert: [...list.insert ?? [], 'block_id'] }],
  ['tags', { keys: ['path','id'], fields: { tag_name: 'tags' }, insert: ['line_number','insert_position'] }],
  ['links', { keys: ['path','id'], fields: { link_target: 'links', link_text: 'text' }, insert: ['line_number','insert_position'] }],
  ['table_cells', { keys: ['path','id'], fields: { cell_value: 'text' }, insert: ['table_index','column_name','row_index','line_number'] }],
  ['table_rows', { keys: ['path','table_index','row_index'], fields: {}, insert: ['row_json','table_index','row_index','table_line_number'] }],
  ['other_files', { keys: ['path'], fields: { content: 'multiline' } }],
]);

export function fieldRules(table: string): FieldRules | undefined {
  return rules.get(table);
}

export function columnWrite(table: string, field: string) {
  const spec = fieldRules(table);

  if (!spec) return undefined;
  if (Object.prototype.hasOwnProperty.call(spec.fields, field) || spec.sql?.includes(field) ||
      table === 'notes_with_properties' && !['path','created','size','rowid','oid','_rowid_'].includes(field)) return 'insert-update';
  if (field === 'path' || spec.insert?.includes(field)) return 'insert';

  return 'read-only';
}

export function checkUpdateFields(sql: string, targets: string[]): void {
  for (const table of targets) {
    if (!fieldRules(table) || table === 'other_files') continue;

    for (const name of updatedColumns(sql, table)) {
      if (columnWrite(table, name) === 'insert-update') continue;

      throw new Error(name[0].toUpperCase() + name.slice(1).replace(/_/g, ' ') + ' is read-only');
    }
  }
}
