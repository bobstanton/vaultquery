import { processEscapeSequences } from '../utils/StringUtils';
import { checkGridFields, gridFieldName, gridFields, fieldValue } from './GridFields';
import { isValidIsoDate, isValidIsoDateTime } from '../utils/DateDisplay';
import { gridInsert, insertOptions, insertResolver, type InsertOptions } from './GridInsert';
import { getErrorMessage } from '../utils/ErrorMessages';
import { renamedNotePath } from '../WriteSync/NoteFileEdits';
import { getFrontMatterInfo, parseYaml } from 'obsidian';
import type { VaultQueryAPI } from '../VaultQueryAPI';
import type { PreparedMarkdownChanges } from '../Services/WriteSyncService';
import type { PreviewResult } from '../Services/PreviewService';
import { readSqlIdentifier, tokenizeSqlStatement, tokenIsWord } from '../utils/SQLParsingUtils';
import { sqliteIdentifierKey, quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { getPropertyColumns } from '../utils/PropertyViewUtils';
import { fieldRules, type FieldEditor } from '../WriteSync/EditableFields';
import { propertyLocation } from '../WriteSync/PropertyMutations';
import { formatUnknownValue } from '../utils/ResultFormatUtils';
import { isRecord } from '../utils/TypeGuards';
import { dataFileFormat } from '../Tabular/TabularTypes';
import { isAbsoluteRootPath } from '../External/ExternalRootSettings';
import type { RenderContext } from './BaseRenderer';
import type { EditRow, GridChange, GridEditing, RowFields } from './GridEditing';

export const gridSnapshots = new WeakMap<readonly EditRow[], { sql: string; revision?: string }>();
const stale = 'The source changed. Reload the results before editing again.';
const core = new Set(['path', 'content', 'title', 'created', 'modified', 'size']);

function gridProjection(sql: string) {
  const tokens = tokenizeSqlStatement(sql);

  if (!tokenIsWord(tokens[0], 'SELECT')) return;
  let i = 1;

  const fields = new Set<string>();

  if (tokens[i]?.value === '*') i++;
  else {
    for (;;) {
      const name = readSqlIdentifier(sql, tokens[i++]);

      if (!name) return;
      const key = sqliteIdentifierKey(name);

      if (fields.has(key)) return;
      fields.add(key);
      if (tokens[i]?.value !== ',') break;
      i++;
    }
  }

  const end = tokens[i - 1].end;

  if (!tokenIsWord(tokens[i++], 'FROM')) return;
  const table = readSqlIdentifier(sql, tokens[i++]);

  if (!table) return;
  const tail = tokens.slice(i);

  if (tail[tail.length - 1]?.value === ';') tail.pop();
  if (tail.length && !['WHERE', 'ORDER', 'LIMIT'].some(word => tokenIsWord(tail[0], word))) return;
  if (tail.some(t => t.value === ';' || t.kind === 'word' && ['FROM', 'JOIN', 'SELECT', 'GROUP', 'HAVING', 'UNION', 'INTERSECT', 'EXCEPT', 'WINDOW'].includes(t.value))) return;

  return { source: sqliteIdentifierKey(table), fields, end };
}

export function gridSource(sql: string, columns: string[]): string | undefined {
  const projection = gridProjection(sql);

  if (!projection) return;
  const { fields, source } = projection;

  if (fields.size && (fields.size !== columns.length || columns.some(name => !fields.has(sqliteIdentifierKey(name))))) return;

  return source;
}

function gridMode({ output }: RenderContext['parsed']) {
  const options = output?.options;
  const mode = formatUnknownValue(options?.editingmode ?? 'none').toLowerCase();

  if (output?.kind !== 'table' || mode === 'none') return;
  if (options?.group || options?.tree || (mode !== 'apply' && mode !== 'realtime')) return 'unsupported';

  return mode;
}

export function editingQuery(parsed: RenderContext['parsed']): string {
  const { query } = parsed;
  const mode = gridMode(parsed);

  if (!mode || mode === 'unsupported') return query;
  const projection = gridProjection(query);

  if (!projection?.fields.size || projection.fields.has('_vq_row_id') || !dataFileFormat(projection.source) || isAbsoluteRootPath(projection.source)) return query;

  return query.slice(0, projection.end) + ', _vq_row_id' + query.slice(projection.end);
}

export async function configureQueryEditing(context: RenderContext, api: VaultQueryAPI): Promise<void> {
  const { results, parsed, settings } = context;
  const mode = gridMode(parsed);

  if (!mode) return;

  const unavailable = (reason: string) => {
    context.editingUnavailable = reason;
  };

  if (mode === 'unsupported') return unavailable(parsed.output?.options?.group || parsed.output?.options?.tree
    ? 'Editing is unavailable with group or tree.' : 'editingMode accepts none, apply, or realtime.');
  if (!settings.allowWriteOperations) return unavailable('Editing requires Enable write operations.');
  if (settings.indexingInterval !== 'realtime') return unavailable('Editing requires real-time indexing.');
  const snapshot = gridSnapshots.get(results);
  let columns = Object.keys(results[0] ?? {});

  if (!results.length) {
    const projection = gridProjection(snapshot?.sql ?? '');

    if (!projection || !['notes', 'notes_with_properties', 'tasks', 'tasks_view'].includes(projection.source)) return;
    columns = projection.fields.size ? [...projection.fields] : await api.gridColumnNames(projection.source);
  }

  const source = gridSource(snapshot?.sql ?? '', columns);

  if (!source) return unavailable('Editing requires SELECT with column names from one table, followed only by WHERE, ORDER BY, or LIMIT.');

  try {
    const options = insertOptions({
      fields: parsed.output?.options?.fields,
      defaults: parsed.output?.options?.defaults,
    });

    context.editing = await prepareEditing(context, api, source, columns, options, mode, snapshot?.revision);
    context.editingUnavailable = undefined;
  } catch (error) {
    unavailable(getErrorMessage(error));
  }
}

type EditingContext = Pick<RenderContext, 'app' | 'settings' | 'sourcePath' | 'results' | 'dataFileColumns'>;

type InlineContext = Pick<RenderContext, 'app' | 'settings'>;

async function inlineOptions(context: InlineContext, api: VaultQueryAPI, sourcePath: string, text: string, action: 'insert' | 'edit') {
  const { settings } = context;

  if (!settings.enableInlineButtons || !settings.allowWriteOperations || settings.indexingInterval !== 'realtime') throw new Error('Inline forms require inline buttons, write operations and real-time indexing.');
  const config: unknown = parseYaml('{' + text + '}');

  if (!isRecord(config)) throw new Error('Expected an inline form.');
  const name = config[action];

  if (typeof name !== 'string' || !name.trim()) throw new Error('Expected a table name.');

  for (const key of Object.keys(config)) {
    if (![action, 'fields', 'path', 'blockId', action === 'insert' ? 'defaults' : 'where'].includes(key)) throw new Error(`Unknown ${action} option "${key}".`);
  }

  const expand = insertResolver({ app: context.app, sourcePath });
  const options = insertOptions(config, action === 'insert' ? expand : undefined);

  for (const key of ['path', 'blockId'] as const) {
    const value = config[key];

    if (value === undefined) continue;
    if (typeof value !== 'string') throw new Error(`Expected a value for ${key}.`);
    options[key] = await expand(value);
    if (!options[key]?.trim()) throw new Error(`Expected a value for ${key}.`);
  }

  const table = name.trim();
  const source = sqliteIdentifierKey(table);
  const csv = dataFileFormat(source) === 'csv' && !isAbsoluteRootPath(table);

  if (csv && options.path) throw new Error(`Use the CSV path as the ${action} source.`);

  const file = csv ? await api.gridCsvSource(table) : undefined;

  if (csv && !file) throw new Error('The CSV file is unavailable.');

  return { table, source, file, options, expand, where: config.where };
}

export async function inlineEdit(context: InlineContext, api: VaultQueryAPI, sourcePath: string, text: string) {
  const { table, source, file, options, expand, where = {} } = await inlineOptions(context, api, sourcePath, text, 'edit');
  const dynamic = !file && !fieldRules(source);

  if (dynamic && !await api.isGridTableView(source)) throw new Error('Expected an editable source.');
  if (!dynamic && options.blockId) throw new Error('Use blockId with a Markdown table view.');
  if (!isRecord(where)) throw new Error('Expected column names and values under where.');
  const columns = file ? file.columns.map(column => column.name) : await api.gridColumnNames(source);
  const match = new Map<string, string | number | null>();

  for (const [key, value] of Object.entries(where)) {
    if (!columns.includes(key)) throw new Error(`Unknown column "${key}".`);
    if (typeof value === 'string') match.set(key, await expand(value));
    else if (value === null || typeof value === 'number' && Number.isFinite(value)) match.set(key, value);
    else if (typeof value === 'boolean') match.set(key, source === 'notes_with_properties' ? String(value) : Number(value));
    else throw new Error(`Expected a single value for "${key}".`);
  }

  if (options.path && match.has('path')) throw new Error('Specify path only once.');
  if (options.path) match.set('path', options.path);
  else if (!file && !dynamic && source !== 'other_files' && !match.has('path')) match.set('path', sourcePath);

  const lookup = () => api.gridEditRows(table, match, options.blockId);
  const results = await lookup();

  if (!results.length) throw new Error('No matching row.');
  if (results.length > 1) throw new Error('Multiple rows match. Add another condition.');
  const row = results[0];
  const editing = await prepareEditing({ app: context.app, settings: context.settings, sourcePath, results, dataFileColumns: file ? columns : undefined },
    api, source, Object.keys(row), options, 'realtime', file?.revision);
  const fields = isRecord(options.fields) ? Object.keys(options.fields).map(gridFieldName) : editing.fields;
  const writable = fields.filter(field => editing.canEdit?.(row, field) !== false);

  if (!writable.length) throw new Error('This row has no editable fields.');

  return {
    editing, row, fields, writable,
    save: async (changes: GridChange[]) => {
      if (!context.settings.enableInlineButtons) throw new Error('Inline buttons are disabled.');
      const current = await lookup();

      if (current.length !== 1 || [...editing.keys, ...fields].some(key => current[0][key] !== row[key])) {
        throw new Error('The row changed. Reopen the form.');
      }

      return editing.save(changes);
    },
  };
}

export async function inlineInsert(context: InlineContext, api: VaultQueryAPI, sourcePath: string, text: string) {
  const { settings } = context;
  const { source, file, options } = await inlineOptions(context, api, sourcePath, text, 'insert');
  const dynamic = !fieldRules(source)?.form && !file;

  if (!dynamic && options.blockId) throw new Error('Use blockId with a Markdown table view.');

  const results = dynamic ? await api.gridTableTargets(source, options.path, options.blockId) : [];

  if (dynamic && !results.length) throw new Error('No matching Markdown table.');
  const columns = file ? file.columns.map(column => column.name) : await api.gridColumnNames(source);
  const { editing, insert } = await prepareFields({ app: context.app, settings, sourcePath, results, dataFileColumns: file ? columns : undefined },
    api, source, columns, options, dynamic, file?.revision);

  if (!insert) throw new Error('This source does not support inserts.');

  return { editing, insert: await insert() };
}

async function prepareFields(context: EditingContext, api: VaultQueryAPI, source: string, columns: string[], options: InsertOptions, dynamic: boolean, snapshotRevision?: string) {
  const { results, settings } = context;
  const hidden = Object.keys(options.defaults).filter(key => !columns.includes(key));
  const schema = hidden.length && !options.inlineResolver ? await api.gridColumnNames(source) : columns;
  const selected = options.inlineResolver && isRecord(options.fields)
    ? Object.keys(options.fields).map(gridFieldName)
    : columns;
  const available = new Set([...selected, ...Object.keys(options.defaults)].filter(name => schema.includes(name)));
  const rules = fieldRules(source);
  let table = source;
  const keys = rules?.keys ?? (dynamic ? ['path', 'table_index', 'row_index'] : ['_vq_row_id']);
  let fields = Object.keys(rules?.fields ?? {});
  let revision: string | undefined;
  let canEdit: RowFields['canEdit'];
  let editor = (_row: EditRow, field: string): FieldEditor => rules?.fields[field] ?? 'text';
  const dataFile = () => api.getDataFileSources().find(file => file.status === 'ready' && file.format
    && sqliteIdentifierKey(file.path) === source && file.relationName === file.path && !isAbsoluteRootPath(file.path));
  const propertyTypes = new Map<string, string>();
  const propertyKey = (row: EditRow, key: string) => JSON.stringify([row.path, key, row.array_index ?? null]);
  const originalNames = new Map<string, string>();

  if (source === 'properties' || source === 'notes_with_properties') {
    if (source === 'notes_with_properties') {
      const properties = await api.query('SELECT DISTINCT key FROM properties');

      for (const property of getPropertyColumns(properties.map(row => String(row.key)))) {
        if (property.keys.length === 1 && !core.has(property.columnName) && available.has(property.columnName)) {
          fields.push(property.columnName);
          originalNames.set(property.columnName, property.keys[0]);
        }
      }
    }

    const paths = [...new Set(results.map(row => row.path))];
    const names = source === 'properties' ? [...new Set(results.map(row => String(row.key)))] : [...originalNames.values()];
    const types = names.length && paths.length ? await api.gridPropertyTypes(paths, names) : [];

    for (const row of types) {
      const index = source === 'properties' ? row.array_index : null;

      propertyTypes.set(JSON.stringify([row.path, row.key, index]), source !== 'properties' && row.array_index !== null ? 'list' : String(row.value_type));
    }

    const defaults = new Map<string, string>();

    if (source === 'notes_with_properties' && names.length) {
      for (const row of await api.gridPropertyDefaults(names)) defaults.set(String(row.key), String(row.kind));
    }

    const type = (row: EditRow, field: string) => {
      const name = originalNames.get(field) ?? String(row.key);
      const kind = propertyTypes.get(propertyKey(row, name));

      return kind && kind !== 'null' ? kind : defaults.get(name);
    };

    canEdit = (row, field) => {
      if (source === 'properties' && field === 'key') return row.array_index === null;
      if (source !== 'properties' && core.has(field)) return true;

      if (originalNames.get(field) === 'tags') return type(row, field) !== 'object';

      return !['list','object'].includes(type(row, field) ?? '');
    };

    editor = (row, field) => {
      if (source === 'properties' && field === 'key') return 'text';
      if (source !== 'properties' && core.has(field)) return rules?.fields[field] ?? 'text';
      const kind = type(row, field);

      if (originalNames.get(field) === 'tags') return 'tag-list';
      if (kind === 'date' || kind === 'datetime-local') return kind;
      if (kind === 'boolean') return 'checkbox';
      if (kind === 'number') return 'number';
      const value = String(row[field]);

      if (isValidIsoDate(value)) return 'date';
      if (isValidIsoDateTime(value)) return 'datetime-local';

      return (row.key === 'tags' || field === 'tags') ? 'tags' : 'text';
    };
  }

  if (source === 'notes' || source === 'notes_with_properties') {
    if (!settings.enabledFeatures.indexContent) fields = fields.filter(field => field !== 'content');
    if (source === 'notes') canEdit = (row, field) => field === 'title' || !columns.includes('content_status') || row.content_status === 'ready';
  } else if (source === 'links') {
    const excluded = columns.includes('frontmatter_key') ? undefined : await api.frontmatterLinkIds(results.map(row => row.id));

    canEdit = row => row.frontmatter_key == null && !excluded?.has(Number(row.id));
  } else if (source === 'other_files') {
    canEdit = row => typeof row.content === 'string' && (!columns.includes('content_status') || row.content_status === 'ready');
  } else if (dynamic) {
    fields = [...available].filter(name => !keys.includes(name) && name !== 'table_name');
  } else if (!rules) {
    const file = dataFile();

    if (!file || !context.dataFileColumns) throw new Error('Editing requires a writable source.');
    if (file.format?.kind === 'json' && file.format.unsafeIntegers) throw new Error('This JSON file is read-only.');
    if (snapshotRevision !== file.revision) throw new Error('The source changed. Reload the results before editing again.');
    table = file.path;
    revision = file.revision;
    const types = new Map(file.columns.map(column => [column.name, column.type]));

    if (file.format?.kind === 'json') canEdit = (row, field) => row[field] != null;

    fields = file.columns.filter(column => column.type !== 'JSON').map(column => column.name);

    editor = (_row, field) => {
      const kind = types.get(field);

      return kind === 'BOOLEAN' ? 'checkbox' : kind === 'INTEGER' || kind === 'REAL' ? 'number' : 'text';
    };
  }

  const writable = fields.filter(field => available.has(field));

  fields = fields.filter(field => columns.includes(field));

  if (!fields.length) throw new Error('This query has no editable columns.');
  const definitions = gridFields(options.fields, fields);

  const fieldEditor = (row: EditRow, field: string) => {
    const definition = definitions.get(field);
    const override = definition?.editor;

    if (!override) return editor(row, field);
    if (override === 'tags' && originalNames.get(field) === 'tags') return 'tag-list';

    return typeof override !== 'string' && !definition.required ? ['', ...override] : override;
  };
  const storage = (row: EditRow, field: string) => {
    if (!definitions.get(field)?.editor) return;
    const kind = editor(row, field);

    if (kind === 'tag-list' || kind === 'number' || kind === 'checkbox' || typeof kind !== 'string') return kind;

    return rules?.fields[field] ?? (revision ? kind : undefined);
  };
  const validate = (row: EditRow, writable: string[]) => checkGridFields(definitions, row, writable);

  const editing: RowFields = {
    fields, columns: options.inlineResolver && options.fields ? [...definitions.keys()] : columns, canEdit, editor: fieldEditor, storage, validate,
    required: fields.filter(field => definitions.get(field)?.required),
    timestamps: source === 'notes' || source === 'notes_with_properties' || source === 'other_files',
    suggestions: async (field, kind, row) => {
      const config = definitions.get(field);

      if (kind === 'links' || config?.folder !== undefined || field === 'path' && (source === 'tasks' || source === 'tasks_view')) {
        return context.app.vault.getMarkdownFiles().filter(file => !config?.folder || file.path.startsWith(config.folder + '/'))
          .map(file => config?.folder !== undefined ? '[[' + context.app.metadataCache.fileToLinktext(file, context.sourcePath ?? '', true) + ']]' : field === 'path' ? file.path : file.path.slice(0, -3));
      }

      if (kind === 'tags' || kind === 'tag-list') {
        return (await api.query('SELECT DISTINCT tag_name FROM tags ORDER BY tag_name')).map(row => kind === 'tag-list' ? String(row.tag_name).replace(/^#/, '') : String(row.tag_name));
      }

      if (source === 'properties' && field === 'key') return (await api.query('SELECT DISTINCT key FROM properties ORDER BY key')).map(row => String(row.key));
      const key = config?.property ?? originalNames.get(field) ?? (source === 'properties' && field === 'value' ? String(row.key) : undefined);

      return key ? api.gridPropertyValues(key) : [];
    },
  };

  const snapshot = { revision };
  const insert = gridInsert(context, api, table, editing, dynamic, options, writable, revision && dataFileFormat(table) === 'csv' ? () => dataFile()?.revision === snapshot.revision : undefined);

  return { editing, keys, table, snapshot, dataFile, insert };
}

async function prepareEditing(context: EditingContext, api: VaultQueryAPI, source: string, columns: string[], options: InsertOptions, mode: GridEditing['mode'], snapshotRevision?: string) {
  const { results, settings } = context;
  const dynamic = !fieldRules(source) && await api.isGridTableView(source);
  const { editing, keys, table, dataFile, insert, snapshot } = await prepareFields(context, api, source, columns, options, dynamic, snapshotRevision);
  const { fields, canEdit } = editing;
  const missing = keys.filter(key => !columns.includes(key));

  if (missing.length) throw new Error(`Editing requires the ${missing.join(', ')} column${missing.length === 1 ? '' : 's'}.`);

  const identities = new Set<string>();

  for (const row of results) {
    if (snapshot.revision ? !Number.isSafeInteger(row._vq_row_id) : typeof row.path !== 'string' || !row.path) throw new Error('Editing requires a path in every row.');
    identities.add(JSON.stringify(keys.map(key => row[key])));
  }

  if (identities.size !== results.length) throw new Error('Editing requires one row per record.');

  return {
    ...editing, keys, insert, mode,
    save: async (changes: GridChange[]) => {
      if (!settings.allowWriteOperations || settings.indexingInterval !== 'realtime') throw new Error('Write operations are disabled.');
      if (changes.some(change => !fields.includes(change.field) || canEdit?.(change.row, change.field) === false)) throw new Error('Field is read-only');
      const batch = gridUpdates(table, keys, changes, editing);
      const preview = await api.previewQuery(batch.sql, batch.params, undefined, true);

      try {
        const parts = preview.multiResults ?? [preview];

        const before = parts.flatMap(part => part.before);
        const after = parts.flatMap(part => part.after);

        if (parts.some(part => part.table !== table || part.op !== 'update') || before.length !== batch.grouped.size || after.length !== batch.grouped.size) throw new Error(stale);

        const identity = (row: EditRow) => JSON.stringify(keys.map(key => row[key]));
        const originals = new Set(before.map(identity));
        const updated = new Set(after.map(identity));

        for (const [row, edits] of batch.grouped) {
          const id = (original: boolean) => JSON.stringify(keys.map(key => {
            const change = edits.find(edit => edit.field === key);

            return change ? original ? change.before : change.value : row[key];
          }));

          if (!originals.delete(id(true)) || !updated.delete(id(false))) throw new Error(stale);
        }

        if (snapshot.revision && dataFile()?.revision !== snapshot.revision) throw new Error(stale);
        const paths = await api.applyPreview(preview);

        if (table === 'notes' || table === 'notes_with_properties') {
          for (const change of changes) {
            if (change.field === 'title') change.row.path = renamedNotePath(String(change.row.path), change.value);
          }
        }

        if (snapshot.revision) snapshot.revision = dataFile()?.revision ?? 'unavailable';

        return paths;
      } finally {
        if (preview.planId) api.discardPreview(preview.planId);
      }
    },
  };
}

function gridUpdates(table: string, keys: string[], changes: GridChange[], editing: RowFields) {
  const { fields, canEdit, validate } = editing;
  const grouped = new Map<EditRow, GridChange[]>();

  for (const change of changes) {
    const row = grouped.get(change.row) ?? [];

    row.push(change);
    grouped.set(change.row, row);
  }

  const values: unknown[] = [];
  const bind = (value: unknown) => "json_extract(?1, '$[" + (values.push(value) - 1) + "]')";
  const statements = Array.from(grouped, ([row, edits]) => {
    validate?.({ ...row, ...Object.fromEntries(edits.map(edit => [edit.field, edit.value])) }, fields.filter(field => canEdit?.(row, field) !== false));
    const assignments = edits.map(edit => {
      let value: unknown = fieldValue(editing, row, edit.field, edit.value, dataFileFormat(table) === 'json');

      if (table === 'tags' && edit.field === 'tag_name' && !edit.value.startsWith('#')) value = '#' + edit.value;
      if ((table === 'tasks' || table === 'tasks_view') && edit.value === '' && !['task_text','status'].includes(edit.field)) value = null;

      return quoteIdentifier(edit.field) + ' = ' + bind(value);
    });
    const conditions = keys.map(key => quoteIdentifier(key) + ' IS ' + bind(edits.find(edit => edit.field === key)?.before ?? row[key]));

    for (const edit of edits) conditions.push(quoteIdentifier(edit.field) + ' IS ' + bind(edit.before));

    return 'UPDATE ' + quoteIdentifier(table) + ' SET ' + assignments.join(', ') + ' WHERE ' + conditions.join(' AND ');
  });

  return { sql: statements.join(';\n'), params: [JSON.stringify(values)], grouped };
}

export function checkGridMarkdown(result: PreviewResult, changes: PreparedMarkdownChanges, indexed: EditRow[]): void {
  const notes = new Map(indexed.map(note => [note.path, note]));
  const parts = result.multiResults ?? [result];

  for (const part of parts) {
    const insert = part.op === 'insert';

    if (part.before.length !== (insert ? 0 : 1) || part.after.length !== 1) throw new Error(stale);
    const before = insert ? part.after[0] : part.before[0];
    const after = part.after[0];
    const path = String(before.path);
    const source = changes.sources.get(path);
    const text = source?.content;

    if (insert && (part.table === 'notes' || part.table === 'notes_with_properties')) {
      const intent = changes.intents.find(item => item.type === 'createNote' && item.path === path);

      if (text !== null || intent?.type !== 'createNote') throw new Error(stale);

      if (typeof after.content === 'string' && after.content) {
        const body = processEscapeSequences(after.content);

        if (!intent.content.endsWith(body)) throw new Error(stale);
        intent.content = intent.content.slice(0, -body.length) + after.content;
      }

      continue;
    }

    if (text == null) throw new Error(stale);
    const info = getFrontMatterInfo(text);

    if ((part.table === 'notes' || part.table === 'notes_with_properties') && before.content !== after.content) {
      const body = text.slice(info.contentStart);
      const indexed = info.exists ? body.trim() : body;
      const intent = changes.intents.find(change => change.type === 'replaceNoteBody' && change.path === path);

      if (before.content !== indexed || intent?.type !== 'replaceNoteBody' || part.table === 'notes' && before.content_status !== 'ready') throw new Error(stale);
      const start = body.indexOf(indexed);

      intent.content = body.slice(0, start) + String(after.content) + body.slice(start + indexed.length);
    }

    if (part.table !== 'properties' && part.table !== 'notes_with_properties') {
      if (part.table === 'notes') continue;
      const note = notes.get(path);
      const body = text.slice(info.contentStart);

      if (!note || note.modified !== source?.file?.stat.mtime || note.size !== source?.file?.stat.size
        || !source?.frontmatterOnly && note.content_status === 'ready' && note.content !== (info.exists ? body.trim() : body)
        || changes.warnings.length || !changes.intents.some(intent => intent.path === path)) throw new Error(stale);
      continue;
    }

    const properties: unknown = parseYaml(source?.frontmatterOnly ? text : info.frontmatter);

    const root = isRecord(properties) ? properties : {};

    for (const field of Object.keys(after)) {
      if (field === 'rowid' || part.table === 'notes_with_properties' && core.has(field) || before[field] === after[field]) continue;
      let name = String(before.key);

      if (part.table === 'notes_with_properties') {
        const mutation = changes.intents.find(item => item.path === path && (item.type === 'setProperty' || item.type === 'deleteProperty')
          && getPropertyColumns([item.key])[0].columnName === field);

        if (!mutation || !('key' in mutation)) throw new Error(stale);
        name = mutation.key;
        if (name === 'tags' && mutation.type === 'setProperty') mutation.valueType = 'list';
      }

      const prop = propertyLocation(root, name, before[field] == null).value;
      const value: unknown = Array.isArray(prop) && typeof before.array_index === 'number' ? prop[before.array_index] : prop;

      if (name === 'tags' && Array.isArray(value) && value.every(item => typeof item === 'string') && JSON.stringify(value) === before[field]) continue;
      if (value != null && typeof value === 'object' || formatUnknownValue(value) !== formatUnknownValue(part.table === 'properties' ? before.value : before[field])) throw new Error(stale);
    }
  }
}
