import { ObsidianContextProvider } from 'placeholder-resolver/obsidian';
import { hasNotePlaceholders, noteTextResolver, plainDate } from '../Services/NoteText';
import { isRecord } from '../utils/TypeGuards';
import { formatUnknownValue } from '../utils/ResultFormatUtils';
import type { VaultQueryAPI } from '../VaultQueryAPI';
import type { RenderContext } from './BaseRenderer';
import type { EditRow, RowFields } from './GridEditing';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { fieldRules } from '../WriteSync/EditableFields';
import { fieldValue, GridFieldError } from './GridFields';

export interface InsertOptions {
  inlineResolver?: ReturnType<typeof insertResolver>;
  fields?: unknown;
  defaults: Record<string, unknown>;
  path?: string;
  blockId?: string;
}

export function insertOptions(config: Record<string, unknown>, inlineResolver?: InsertOptions['inlineResolver']): InsertOptions {
  const defaults = config.defaults ?? {};

  if (!isRecord(defaults)) throw new Error('Expected a mapping under defaults.');

  return { inlineResolver, fields: config.fields, defaults };
}

export function insertResolver(context: Pick<RenderContext, 'app' | 'sourcePath'>) {
  const provider = new ObsidianContextProvider(context.app, context.sourcePath ?? '');
  let snapshot: Record<string, unknown> | undefined;
  const resolve = noteTextResolver({
    getEagerProperties: () => snapshot ??= provider.getEagerProperties(),
    getLazyProperties: () => provider.getLazyProperties(),
  });

  return (value: string) => hasNotePlaceholders(value) ? resolve(value) : Promise.resolve(value);
}

async function resolveDefaults(defaults: InsertOptions['defaults'], expand: ReturnType<typeof insertResolver>) {
  const entries = await Promise.all(Object.entries(defaults).map(async ([key, value]): Promise<[string, string]> => {
    if (Array.isArray(value) && key === 'tags' && value.every(tag => typeof tag === 'string')) return [key, JSON.stringify(await Promise.all(value.map(expand)))];
    if (!['boolean','string','number'].includes(typeof value) && !(value instanceof Date)) throw new Error(`Invalid default for "${key}".`);

    return [key, await expand(value instanceof Date ? plainDate(value) : formatUnknownValue(value))];
  }));

  return Object.fromEntries(entries);
}

export interface GridInsert {
  fields: string[];
  required: string[];
  initial: EditRow;
  destinations?: string[];
  save: (values: Record<string, string>) => Promise<string[]>;
}

function notePath(value: string) {
  const path = value.trim();

  if (!path || /[\\:*?"<>|]/.test(path) || path.split('/').some(part => !part || part.startsWith('.') || part !== part.trim())) {
    throw new GridFieldError('path', 'Enter a vault-relative note path.');
  }

  return path.endsWith('.md') ? path : path + '.md';
}

export function gridInsert(context: Pick<RenderContext, 'app' | 'settings' | 'results' | 'sourcePath'>, api: VaultQueryAPI, table: string, editing: RowFields, dynamic: boolean, options: InsertOptions, writable: string[], csvCurrent?: () => boolean): (() => Promise<GridInsert>) | undefined {
  const form = fieldRules(table)?.form;
  const note = form?.target === 'note';
  const task = form?.target === 'task';
  const inline = Boolean(options.inlineResolver);
  const names = Object.keys(options.defaults);

  if (!form && !dynamic && !csvCurrent) {
    if (names.length) throw new Error('Defaults require an insertable source.');

    return;
  }

  const targets = new Map<string, EditRow>();
  const allowed = (field: string) => writable.includes(field) && !form?.exclude?.includes(field) && (table !== 'notes_with_properties' || editing.canEdit?.({}, field) !== false);
  const columns = editing.columns ?? editing.fields;
  const fields = inline && options.fields ? [...columns] : columns.filter(allowed);

  for (const name of [...fields, ...names]) {
    if (!allowed(name) && !(name === 'path' && (task || note))) throw new Error(`Unknown or read-only insert field "${name}".`);
  }

  if (!csvCurrent) fields.unshift('path');
  const required = form?.required ?? (dynamic ? ['path'] : []);
  const insertFields = [...new Set([...fields, ...names])];

  for (const name of required) {
    if (insertFields.includes(name)) continue;
    if (inline || names.length) throw new Error(`Inserts require ${name}.`);

    return;
  }

  const initial: EditRow = {};

  for (const [name, value] of Object.entries(form?.defaults ?? {})) {
    if (fields.includes(name)) initial[name] = value;
  }

  if (dynamic) {
    for (const { path, table_index } of context.results) {
      targets.set(`${String(path)} (table_index ${Number(table_index)})`, { path, table_index });
    }

    if (targets.size === 1) initial.path = [...targets.keys()][0];
  }

  if (task) {
    const paths = new Set(context.results.map(row => row.path));

    if (paths.size === 1) initial.path ??= [...paths][0];
    if (inline) initial.path = context.sourcePath;
  }

  return async () => {
    const defaults = await resolveDefaults(options.defaults, options.inlineResolver ?? insertResolver(context));
    const rowDefaults: EditRow = { ...initial, ...defaults };

    for (const [name, value] of Object.entries(defaults)) {
      try {
        const kind = editing.editor?.(rowDefaults, name);

        if (value || kind !== 'number') rowDefaults[name] = fieldValue(editing, rowDefaults, name, value);
        if (required.includes(name) && !fields.includes(name) && !value.trim()) throw new GridFieldError(name, 'A value is required.');
      } catch (error) {
        if (!(error instanceof GridFieldError)) throw error;

        throw new Error(`Invalid default for "${name}". ${error.message}`);
      }
    }

    if (!dynamic && options.path) rowDefaults.path = options.path;

    return { fields, required, initial: rowDefaults, destinations: dynamic ? [...targets.keys()] : undefined, save: values => save(values, rowDefaults) };
  };

  async function save(values: Record<string, string>, initial: EditRow) {
    const { settings, app } = context;

    if (!settings.allowWriteOperations || inline && !settings.enableInlineButtons || settings.indexingInterval !== 'realtime') throw new Error('Write operations are disabled.');
    const row: EditRow = { __proto__: null };
    const input = { ...initial };

    for (const field of fields) {
      if (Object.prototype.hasOwnProperty.call(values, field)) input[field] = values[field];
    }

    editing.validate?.(input, fields);

    for (const field of insertFields) {
      const value = formatUnknownValue(input[field]);

      if (required.includes(field) && !value.trim()) throw new GridFieldError(field, `${field} is required.`);
      if (!value && form) continue;
      const kind = editing.editor?.(initial, field);
      const normalized = !value && kind === 'number' ? '' : fieldValue(editing, initial, field, value);

      if (kind === 'tag-list' && normalized === '[]') continue;
      row[field] = normalized;
    }

    if (note) {
      row.path = notePath(formatUnknownValue(input.path));
      if (table === 'notes') row.content ??= '';
      if (app.vault.getAbstractFileByPath(String(row.path))) throw new GridFieldError('path', 'The note already exists.');
    } else if (dynamic) {
      const target = targets.get(formatUnknownValue(input.path));

      if (!target) throw new GridFieldError('path', 'Select a table.');
      const current = await api.gridTableTargets(table, String(target.path), options.blockId);

      if (!current.some(item => item.table_index === target.table_index)) throw new GridFieldError('path', 'The destination table changed. Reopen the form.');
      Object.assign(row, target);
    } else if (task) {
      row.path = notePath(formatUnknownValue(input.path));
      if (!app.vault.getAbstractFileByPath(String(row.path))) throw new GridFieldError('path', 'Select an existing note.');
    }

    const columns = Object.keys(row);
    const sql = `INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
    const preview = await api.previewQuery(sql, Object.values(row), undefined, !csvCurrent);

    try {
      const inserted = preview.after[0];

      if (preview.op !== 'insert' || preview.table !== table || preview.after.length !== 1 ||
          (csvCurrent ? !csvCurrent() : inserted.path !== row.path) || dynamic && inserted.table_index !== row.table_index) {
        throw new Error('The source changed. Reload the results before inserting.');
      }

      return await api.applyPreview(preview);
    } finally {
      if (preview.planId) api.discardPreview(preview.planId);
    }
  }
}
