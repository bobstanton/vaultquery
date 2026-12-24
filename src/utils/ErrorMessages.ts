export const ERROR_MESSAGES = {
  QUERY_SELECT_ONLY: 'Read queries require a single SELECT statement.',
  QUERY_TRIGGER_ACTIONS: 'Trigger actions are not available in read queries.',
  UNSUPPORTED_STATEMENT: (keyword: string) => `Unsupported SQL statement: ${keyword}.`,
  WRITE_OPERATIONS_DISABLED: 'Write operations are off. Enable them in VaultQuery settings to preview changes.',
  WRITE_OPERATIONS_DISABLED_APPLY: 'Write operations are off. Enable them in VaultQuery settings to apply changes.',

  FILE_NOT_FOUND: (path: string) => `File not found: ${path}`,
  FILE_NOT_MARKDOWN: (path: string) => `File not found or not a markdown file: ${path}`,

  DATABASE_READ_FAILED: (path: string, error: string) => `Could not read the database at '${path}': ${error}`,
  SQL_QUERY_FAILED: (error: string) => `Query failed: ${error}`,
  SQL_RUN_FAILED: (error: string) => `SQL statement failed: ${error}`,
  SQL_PREPARE_FAILED: 'Could not prepare SQL statement',

  PREVIEW_FAILED: (error: string) => `Preview failed: ${error}`,
  APPLY_FAILED: (error: string) => `Could not apply changes: ${error}`,

  DML_UNSUPPORTED_OPERATION: 'Only INSERT, UPDATE, and DELETE can be previewed.',
  DML_TABLE_NOT_FOUND: 'Could not identify the table being changed.',
  DML_INVALID_STATEMENT: (stmt: string) => `Unsupported statement: "${stmt}". Use INSERT, UPDATE, or DELETE.`,
  DML_TABLE_NOT_DETERMINED: (stmt: string) => `Could not identify the table in statement: "${stmt}"`,

} as const;

export const INFO_MESSAGES = {
  NO_RESULTS: 'No results',
  FILES_UPDATED: (count: number) => `Updated ${count} file(s)`,
  CHANGES_SKIPPED: (count: number) => `${count} change(s) skipped - see developer console`,
} as const;

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  return JSON.stringify(error);
}

export function isSqlSyntaxError(error: unknown): boolean {
  return /syntax error$|^incomplete input$|^unrecognized token:/i.test(getErrorMessage(error));
}

export function friendlySqliteError(error: unknown, context: { table?: string }): string {
  const message = getErrorMessage(error);

  if (message.includes('FOREIGN KEY constraint failed')) {
    const tableHint = context?.table ? ` in '${context.table}'` : '';

    return `Foreign key constraint failed${tableHint}. Check that the referenced rows exist.`;
  }

  const notNullMatch = message.match(/NOT NULL constraint failed: (\w+)\.(\w+)/);

  if (notNullMatch) {
    return `Missing required column: '${notNullMatch[2]}' cannot be NULL in table '${notNullMatch[1]}'.`;
  }

  const uniqueMatch = message.match(/UNIQUE constraint failed: (.+)/);

  if (uniqueMatch) {
    return `Duplicate value: ${uniqueMatch[1]} must be unique. A record with this value already exists.`;
  }

  const noColumnMatch = message.match(/no such column: (\w+)/i);

  if (noColumnMatch) {
    return `Unknown column: '${noColumnMatch[1]}'. Check the column name in the schema reference.`;
  }

  const tableNoColumnMatch = message.match(/table (\w+) has no column named (\w+)/i);

  if (tableNoColumnMatch) {
    return `Unknown column: '${tableNoColumnMatch[2]}' in table '${tableNoColumnMatch[1]}'. Check the schema reference.`;
  }

  const noTableMatch = message.match(/no such table: (\w+)/i);

  if (noTableMatch) {
    return `Unknown table: '${noTableMatch[1]}'.`;
  }

  return message;
}
