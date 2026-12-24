import { escapeSqlString, quoteIdentifier, sqliteIdentifierKey } from '../utils/SqlIdentifierUtils';
import { validateCsvHeaders } from './CsvCodec';
import type { JsonValue } from './JsonCodec';
import type { JsonArrayView, TabularDocument } from './TabularTypes';

export type TabularSchema = Pick<TabularDocument, 'path' | 'columns' | 'format'>;

export function discoverArrays(entries: JsonValue[], scalar: boolean, maxColumns: number): JsonArrayView[] {
  const views = new Map<string, { steps: string[][]; fields: Set<string> | null }>();

  function visit(value: JsonValue, parents: string[][], keys: string[]): void {
    if (!value || typeof value !== 'object') return;

    if (!Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (!key.includes('\0') && child && typeof child === 'object') visit(child, parents, [...keys, key]);
      }

      return;
    }

    const steps = [...parents, keys];
    const path = JSON.stringify(steps);
    let view = views.get(path);

    if (!view) {
      view = { steps, fields: new Set() };
      views.set(path, view);
    }

    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) view.fields = null;
      else if (view.fields) {
        for (const key of Object.keys(item)) {
          view.fields.add(key);

          if (view.fields.size > maxColumns - 2) {
            view.fields = null;
            break;
          }
        }
      }

      visit(item, steps, []);
    }
  }

  for (const entry of entries) visit(entry, [], scalar ? ['value'] : []);

  return Array.from(views.values(), ({ steps, fields }) => {
    const names = Array.from(fields ?? []);

    if (names.length) {
      try {
        validateCsvHeaders(names, steps.flat().join('.'));
      }
      catch {
        return { steps, fields: [] };
      }
    }

    return { steps, fields: names };
  });
}

export function jsonViewName(table: string, view: JsonArrayView): string {
  const suffix = view.steps.map(keys => keys.length ? keys.map(key => /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key) ? key : JSON.stringify(key)).join('.') : '[]').join('.');

  return table + '#' + suffix + (view.suffix ? '~' + view.suffix : '');
}

export function uniqueViewNames(views: JsonArrayView[]): JsonArrayView[] {
  const counts = new Map<string, number>();

  return views.map(view => {
    const name = sqliteIdentifierKey(jsonViewName('', view));
    const count = (counts.get(name) ?? 0) + 1;

    counts.set(name, count);

    return count === 1 ? view : { ...view, suffix: count };
  });
}

export function hasWrapper(schema: TabularSchema): boolean {
  return schema.format.kind === 'json' && Boolean(schema.format.arrays?.some(view => view.wrapper));
}

export function storageName(schema: TabularSchema): string {
  return schema.format.kind === 'json' && schema.format.arrays && (schema.columns.some(column => column.type === 'JSON') || hasWrapper(schema))
    ? '_vq_json:' + schema.path : schema.path;
}

const jsonPath = (keys: string[]) => "'$" + keys.map(key => '.' + escapeSqlString(JSON.stringify(key))).join('') + "'";

export function arraySelect(table: string, view: JsonArrayView): string {
  const joins: string[] = [];
  let parent = 'r."_vq_row_id"';
  let id = parent;

  view.steps.forEach((keys, index) => {
    const source = index ? 'a' + (index - 1) + '.value' : 'r.' + quoteIdentifier(view.wrapper ? '_vq_wrapper' : keys[0]);
    const path = jsonPath(index || view.wrapper ? keys : keys.slice(1));
    const check = index ? `a${index - 1}.type IN ('object','array') AND ` : '';
    const alias = 'a' + index;

    joins.push(`JOIN jsonb_each(CASE WHEN ${check}json_type(${source}, ${path}) = 'array' THEN ${source} END, ${path}) AS ${alias}`);
    parent = id;
    id += " || ':' || " + alias + '.key';
  });

  const item = 'a' + (view.steps.length - 1);
  const fields = view.fields.length
    ? view.fields.map(key => `json_extract(${item}.value, ${jsonPath([key])}) AS ${quoteIdentifier(key)}`)
    : [`CASE WHEN ${item}.type IN ('object','array') THEN json(${item}.value) ELSE ${item}.value END AS value`];

  return `SELECT ${id} AS _vq_row_id, ${parent} AS _vq_parent_id, ${item}.key AS _vq_index, ${fields.join(', ')} FROM ${quoteIdentifier(table)} AS r ${joins.join(' ')}`;
}

export function publicSelect(schema: TabularSchema): string {
  const fields = schema.columns.map(column => {
    const key = quoteIdentifier(column.name);

    return column.type === 'JSON' ? `json(${key}) AS ${key}` : key;
  });

  return `SELECT "_vq_row_id", ${fields.join(', ')} FROM ${quoteIdentifier(storageName(schema))}`;
}

export function tabularViews(schema: TabularSchema): Map<string, string> {
  const views = new Map<string, string>();
  const table = storageName(schema);

  if (table !== schema.path && schema.format.kind === 'json') {
    views.set(schema.path, publicSelect(schema));

    for (const view of schema.format.arrays ?? []) {
      views.set(jsonViewName(schema.path, view), arraySelect(table, view));
    }
  }

  return views;
}

export function jsonSourceName(name: string): string {
  if (/^_vq_json:/i.test(name)) return name.slice('_vq_json:'.length);

  const local = /^(.*\.json)#.+$/i.exec(name);

  if (local) return local[1];
  if (/\.(?:csv|json)$/i.test(name)) return name;

  return name.replace(/^([a-z][a-z0-9_]*)#.+$/i, '$1');
}
