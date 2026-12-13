import type { DataFileFormat } from '../Tabular/TabularTypes';

export const REMOTE_BLOCK_LANGUAGES: Record<DataFileFormat, string> = {
  csv: 'vaultquery-remote-csv',
  json: 'vaultquery-remote-json',
};

export const REMOTE_DATA_LANGUAGES = new Set(Object.values(REMOTE_BLOCK_LANGUAGES));
