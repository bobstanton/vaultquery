import { SharedSQLFunctions } from './SharedSQLFunctions';
import { assertSQLiteHeader } from './InspectDatabase';
import type { SqlJsStatic } from 'sql.js';
import type { PreviewResult } from '../Services/PreviewService';
import { detectDmlOperation, extractDmlTargetSchema, extractDmlTargetTable, splitSqlStatements } from '../utils/SQLParsingUtils';
import { toSqlParameters } from '../utils/TypeGuards';
import { quoteIdentifier } from '../utils/SqlIdentifierUtils';
import { collectStatementRows } from './StatementRows';

export interface AttachedWrite {
  id: string;
  registration: string;
  path: string;
  digest: string;
  output: ArrayBuffer;
}

export function attachedWriteTarget(sql: string): string | undefined {
  const statements = splitSqlStatements(sql);
  const alias = statements.map(extractDmlTargetSchema).find(schema => schema && !/^(main|temp)$/i.test(schema));

  if (alias && statements.length !== 1) throw new Error('Edit one attached database statement at a time.');

  return alias;
}

export function stageAttachedWrite(sqlite: SqlJsStatic, input: ArrayBuffer, sql: string, params: unknown[]) {
  const alias = attachedWriteTarget(sql);
  const table = extractDmlTargetTable(sql);
  const op = detectDmlOperation(sql);

  if (!alias || !table || !op) throw new Error('Expected a qualified INSERT, UPDATE or DELETE.');
  assertSQLiteHeader(input);
  const owner = new sqlite.Database(new Uint8Array(input));
  const db = new sqlite.Database();

  try {
    const path = owner.exec('PRAGMA database_list')[0]?.values[0]?.[2];

    if (typeof path !== 'string') throw new Error('Unable to open SQLite snapshot.');
    db.run('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;');
    SharedSQLFunctions.registerPortable(db);
    db.run('ATTACH DATABASE ? AS ?', [path, alias]);
    const schema = quoteIdentifier(alias);
    const target = schema + '.' + quoteIdentifier(table);
    const columns = db.exec(`PRAGMA ${schema}.table_info(${quoteIdentifier(table)})`)[0]?.values;

    if (!columns?.length) throw new Error('Unknown SQLite table.');
    const fields = columns.map(column => quoteIdentifier(String(column[1])));
    const keys = columns.filter(column => Number(column[5]) > 0).sort((a, b) => Number(a[5]) - Number(b[5])).map(column => String(column[1]));

    for (const side of ['old', 'new']) {
      if ((side === 'old' && op === 'insert') || (side === 'new' && op === 'delete')) continue;
      db.run(`CREATE TEMP TABLE vq_${side} (${fields.join(',')})`);
      db.run(`CREATE TEMP TRIGGER capture_${side} AFTER ${op} ON ${target} BEGIN
        INSERT INTO vq_${side} VALUES (${fields.map(field => side + '.' + field).join(',')}); END`);
    }

    if (op !== 'delete') {
      db.run(`CREATE TEMP TRIGGER prevent_replace BEFORE DELETE ON ${target} BEGIN
        SELECT RAISE(ABORT, 'Cannot replace rows outside the preview.'); END`);
    }

    const statement = db.prepare(sql);

    try {
      statement.bind(toSqlParameters(params));
      while (statement.step()) continue;
    } finally {
      statement.free();
    }

    const rows = (side: string) => {
      const stmt = db.prepare('SELECT * FROM temp.vq_' + side);

      try {
        return collectStatementRows(stmt);
      }
      finally {
        stmt.free();
      }
    };
    const before = op === 'insert' ? [] : rows('old');
    const after = op === 'delete' ? [] : rows('new');
    const count = db.getRowsModified();
    const total = db.exec('SELECT total_changes()')[0].values[0][0];

    if (total !== count + before.length + after.length || count !== Math.max(before.length, after.length)) {
      throw new Error('The write would change more than the preview shows. Use a single-table write.');
    }

    const preview: PreviewResult = {
      op, table: alias + '.' + table, pkCols: keys, ids: (before.length ? before : after).map(row => keys.map(key => row[key])),
      before, after, sqlToApply: [],
    };

    db.run('DETACH DATABASE ?', [alias]);
    const output = owner.export().slice().buffer;

    return { preview, output };
  } finally {
    db.close();
    owner.close();
  }
}
