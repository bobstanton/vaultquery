import type { Database } from 'sql.js';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { rewriteTriggerWithPrefix, rewriteTriggerTarget } from '../utils/SQLParsingUtils';

export const USER_TRIGGER_PREFIX = '_vq_user_';

export const USER_TRIGGER_FILTER = `type = 'trigger' AND name GLOB '${USER_TRIGGER_PREFIX}*'`;

export function dropUserTriggers(db: Database): void {
  const names = db.exec(`SELECT name FROM sqlite_schema WHERE ${USER_TRIGGER_FILTER}`)[0]?.values ?? [];

  for (const [name] of names) db.run(`DROP TRIGGER IF EXISTS ${quoteIdentifier(String(name))}`);
}

interface TriggerActivationDb {
  run(sql: string): unknown;
}

export function activateUserTrigger(db: TriggerActivationDb, triggerName: string, triggerSql: string): void {
  const prefixedName = `${USER_TRIGGER_PREFIX}${triggerName}`;

  db.run(`DROP TRIGGER IF EXISTS ${quoteIdentifier(prefixedName)}`);

  const sqlWithTableRowsRewrite = rewriteTriggerTarget(triggerSql, 'table_rows', '_table_row_events');

  db.run(rewriteTriggerWithPrefix(sqlWithTableRowsRewrite, USER_TRIGGER_PREFIX));
}
