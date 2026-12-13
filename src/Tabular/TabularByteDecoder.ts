import { parseCsv, serializeCsv } from './CsvCodec';
import { parseJson, serializeJson } from './JsonCodec';
import { checkDataFileSize } from './TabularLimits';
import { DataFileError } from './TabularTypes';
import type { DataFileFormat, RowOrigins, TabularDocument, TabularParseLimits, TabularParseOptions, TabularRows } from './TabularTypes';

const PARSERS: Record<DataFileFormat, (source: string, path: string, limits: TabularParseLimits, options: TabularParseOptions) => TabularDocument> = {
  csv: parseCsv,
  json: parseJson,
};

/** The BOM is kept in the decoded source so each parser can record it and a write can restore it. */
export function decodeDataFileBytes(bytes: ArrayBuffer | Uint8Array, path: string, format: DataFileFormat | undefined, limits: TabularParseLimits, options: TabularParseOptions = {}): TabularDocument {
  if (!format) throw new DataFileError(path, 'format', 'Only CSV and JSON files are indexed as tables.');

  return PARSERS[format](decodeDataFileText(bytes, path, limits), path, limits, options);
}

export function decodeDataFileText(bytes: ArrayBuffer | Uint8Array, path: string, limits: TabularParseLimits): string {
  checkDataFileSize(path, bytes.byteLength, limits);

  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  }
  catch {
    throw new DataFileError(path, 'encoding', 'The file is not valid UTF-8.');
  }
}

export function serializeDataFile(document: TabularDocument, rows: TabularRows, limits: TabularParseLimits, origins: RowOrigins): string {
  const unchanged = rows.length === document.rows.length
    && rows.every((row, index) => row.length === document.columns.length && row.every((value, column) => value === document.rows[index][column]));

  if (unchanged) {
    checkDataFileSize(document.path, document.sourceBytes, limits);

    return document.source;
  }

  const { format } = document;

  return format.kind === 'csv' ? serializeCsv({ ...document, format }, rows, limits) : serializeJson({ ...document, format }, rows, limits, origins);
}
