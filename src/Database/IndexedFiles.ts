import { readRecord } from './QueryValues';
import type { QueryRow } from './QueryValues';

interface IndexedFilesDatabase {
  all(sql: string, params?: (string | number | null)[]): Promise<QueryRow[]>;
}

interface IndexedFileRecord {
  path: string;
  modified: number;
}

export async function getIndexedFilesFromDatabase(database: IndexedFilesDatabase): Promise<IndexedFileRecord[]> {
  const results = await database.all('SELECT path, modified FROM notes');

  return results.map(row => readRecord(row, { path: 'text', modified: 'number' }));
}
