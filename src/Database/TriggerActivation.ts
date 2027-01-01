import type { Database } from 'sql.js';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { rewriteTriggerWithPrefix, rewriteTriggerTarget, sqlUpdatesColumn, updatedColumns } from '../utils/SQLParsingUtils';

export const USER_TRIGGER_PREFIX = '_vq_user_';

export const USER_TRIGGER_FILTER = `type = 'trigger' AND name GLOB '${USER_TRIGGER_PREFIX}*'`;

export function dropUserTriggers(db: Database): void {
  const names = db.exec(`SELECT name FROM sqlite_schema WHERE ${USER_TRIGGER_FILTER}`)[0]?.values ?? [];

  for (const [name] of names) db.run(`DROP TRIGGER IF EXISTS ${quoteIdentifier(String(name))}`);
}

interface TriggerActivationDb {
  run(sql: string): unknown;
}

export function assertTriggerAllowed(triggerSql: string): void {
  if (sqlUpdatesColumn(triggerSql, 'notes', 'content')) {
    throw new Error('UPDATE notes SET content is not auto-synced. Use vq_replace_content() or vq_set_content() instead.');
  }
}

export function activateUserTrigger(db: TriggerActivationDb, triggerName: string, triggerSql: string): void {
  assertTriggerAllowed(triggerSql);
  const prefixedName = `${USER_TRIGGER_PREFIX}${triggerName}`;

  db.run(`DROP TRIGGER IF EXISTS ${quoteIdentifier(prefixedName)}`);

  const sqlWithTableRowsRewrite = rewriteTriggerTarget(triggerSql, 'table_rows', '_table_row_events');

  db.run(rewriteTriggerWithPrefix(sqlWithTableRowsRewrite, USER_TRIGGER_PREFIX));
}

const INDEX_UPDATES = [
  ['tasks', 'update_task', 'line_number', 'status', 'task_text'],
  ['headings', 'update_heading', 'line_number', 'level', 'heading_text'],
  ['list_items', 'update_list_item', 'line_number', 'content'],
  ['properties', 'set_property', 'key', 'value'],
] as const;

export function installIndexUpdateSync(db: Database, activationSql: string): void {
  for (const [table, action, key, first, second] of INDEX_UPDATES) {
    const updated = updatedColumns(activationSql, table);

    if (!updated.has(first) && !(second && updated.has(second))) continue;
    const fields = second ? [first, second] : [first];
    const changed = fields.map(field => `NEW.${field} IS NOT OLD.${field}`);
    const values = fields.map((field, index) => `CASE WHEN ${changed[index]} THEN NEW.${field} END`);

    db.run(`CREATE TEMP TRIGGER IF NOT EXISTS _vq_sync_${table}
      AFTER UPDATE OF ${fields.join(', ')} ON main.${table}
      WHEN (${changed.join(' OR ')})${table === 'properties' ? ' AND NEW.array_index IS NULL' : ''}
      BEGIN SELECT _vq_sync('${action}', NEW.path, NEW.${key}, ${values[0]}, ${values[1] ?? 'NULL'}); END`);
  }
}
