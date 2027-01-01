import { checkedValue as isChecked, formatUnknownValue } from '../utils/ResultFormatUtils';
import { isRecord } from '../utils/TypeGuards';
import { parseJsonList } from '../utils/FrontmatterValueParser';
import { isValidIsoDate, isValidIsoDateTime } from '../utils/DateDisplay';
import type { FieldEditor } from '../WriteSync/EditableFields';
import type { EditRow, RowFields } from './GridEditing';

export { isChecked };

export class GridFieldError extends Error {
  constructor(readonly field: string, message: string) {
    super(message);
  }
}

interface GridField {
  required: boolean;
  editor?: FieldEditor;
  property?: string;
  folder?: string;
}

export function gridFieldName(label: string) {
  return label.replace(/\*$/, '').trim();
}

export function gridFields(options: unknown, writable: string[]) {
  const fields = new Map<string, GridField>();

  if (options == null) return fields;
  if (!isRecord(options)) throw new Error('Expected field names and types under fields.');

  for (const [label, value] of Object.entries(options)) {
    const name = gridFieldName(label);
    const field: GridField = { required: label.endsWith('*') };

    if (!writable.includes(name)) throw new Error(`Unknown or read-only field "${name}".`);
    if (fields.has(name)) throw new Error(`Duplicate field "${name}".`);
    fields.set(name, field);

    if (Array.isArray(value) && value.length) {
      field.editor = value.map(String);
      continue;
    }

    const [kind, ...args] = formatUnknownValue(value).trim().split(/\s+/);
    const argument = args.join(' ');

    switch (kind) {
      case '': break;
      case 'list':
        if (name !== 'tags') throw new Error('Only tags support list editing.');
        field.editor = 'tags';
        break;
      case 'text':
        field.editor = 'text';
        field.property = argument || undefined;
        break;
      case 'note':
        field.editor = 'links';
        field.folder = argument.replace(/\/$/, '');
        break;
      case 'number':
      case 'checkbox':
      case 'date':
        field.editor = kind;
        break;
      case 'datetime':
        field.editor = 'datetime-local';
        break;
      default: throw new Error(`Unknown field type for "${name}".`);
    }
  }

  return fields;
}

export function tagNames(text: string): string[] {
  const list = parseJsonList(text) ?? text.split(/[,\s]+/);
  const names = new Map<string, string>();

  for (const item of list) {
    const tag = formatUnknownValue(item).trim().replace(/^#/, '');

    if (tag) names.set(tag.toLowerCase(), tag);
  }

  return [...names.values()];
}

export function checkGridFields(fields: Map<string, GridField>, row: EditRow, writable: string[]) {
  for (const [name, field] of fields) {
    if (!writable.includes(name)) continue;
    const value = formatUnknownValue(row[name]).trim();

    if (field.required && (!value || value === '[]')) throw new GridFieldError(name, `${name} is required.`);
    if (value && Array.isArray(field.editor) && !field.editor.includes(value)) throw new GridFieldError(name, `Invalid choice for ${name}.`);
  }
}

export function checkboxText(original: unknown, checked: boolean): string {
  const numeric = original === 0 || original === 1 || original === '0' || original === '1';

  return String(numeric ? Number(checked) : checked);
}

export function fieldValue(editing: RowFields, row: EditRow, field: string, value: string, json = false) {
  const kind = editing.editor?.(row, field);
  const storage = editing.storage?.(row, field);

  if (kind !== storage && storage !== undefined) {
    convertField(field, kind, value, false);

    const stored = kind === 'checkbox' && storage === 'number' ? String(Number(isChecked(value))) : value;

    return convertField(field, storage, stored, json);
  }

  return convertField(field, kind, value, json);
}

function convertField(field: string, kind: FieldEditor | undefined, value: string, json: boolean) {
  if (value.includes('\0')) throw new GridFieldError(field, 'NUL characters cannot be saved.');
  if (kind === 'tag-list') return JSON.stringify(tagNames(value));

  if (kind === 'number') {
    const number = Number(value);

    if (!value.trim() || !Number.isFinite(number)) throw new GridFieldError(field, 'Invalid number.');
    if (Number.isInteger(number) && !Number.isSafeInteger(number)) throw new GridFieldError(field, 'Number exceeds the safe integer range.');

    return json ? number : String(number);
  }

  if (kind === 'checkbox') {
    if (!['true', 'false', '0', '1'].includes(value)) throw new GridFieldError(field, 'Invalid checkbox value.');

    return json ? Number(isChecked(value)) : String(isChecked(value));
  }

  if (value && kind === 'date' && !isValidIsoDate(value)) throw new GridFieldError(field, 'Invalid date.');
  if (value && kind === 'datetime-local' && !isValidIsoDateTime(value)) throw new GridFieldError(field, 'Invalid date and time.');
  if (Array.isArray(kind) && !kind.includes(value)) throw new GridFieldError(field, 'Invalid choice.');

  return value;
}
