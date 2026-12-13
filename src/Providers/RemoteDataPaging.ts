import { appendAll } from '../utils/ArrayUtils';
import { parseCsv, serializeCsv } from '../Tabular/CsvCodec';
import { pagedJsonDocument, readJsonRows, type JsonValue } from '../Tabular/JsonCodec';
import { decodeDataFileText } from '../Tabular/TabularByteDecoder';
import { checkDataFileSize, dataFileUtf8ByteLength } from '../Tabular/TabularLimits';
import type { CsvFormat, DataFileFormat, TabularDocument, TabularParseLimits, TabularParseOptions, TabularValue } from '../Tabular/TabularTypes';

export type RemotePaging = ({ kind: 'offset' | 'page'; parameter: string } | { kind: 'cursor'; parameter: string; next: string }) & { maxPages?: number };

export type FetchRemotePage = (url: string, maxBytes: number) => Promise<Uint8Array>;

const PAGING_KEYS = ['offset', 'page', 'cursor', 'next', 'maxPages'];

export function readRemotePaging(settings: ReadonlyMap<string, string>, format: DataFileFormat): RemotePaging {
  for (const key of settings.keys()) if (!PAGING_KEYS.includes(key)) throw new Error(`Remote paging accepts only ${PAGING_KEYS.join(', ')}.`);
  const modes = (['offset', 'page', 'cursor'] as const).filter(mode => settings.has(mode));

  if (modes.length !== 1) throw new Error('Remote paging needs exactly one of offset, page or cursor.');
  const kind = modes[0];
  const parameter = settings.get(kind) ?? '';
  const next = settings.get('next');
  const limit = settings.get('maxPages');
  const maxPages = limit === undefined ? {} : { maxPages: Number(limit) };

  if (!/^[\w.$[\]-]+$/.test(parameter)) throw new Error(`Remote paging ${kind} needs a query parameter name.`);
  if (limit !== undefined && (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(maxPages.maxPages))) throw new Error('Remote paging maxPages must be a positive whole number.');

  if (kind !== 'cursor') {
    if (next !== undefined) throw new Error('Remote paging next applies only to cursor paging.');

    return { kind, parameter, ...maxPages };
  }

  if (format !== 'json') throw new Error('Remote cursor paging requires JSON.');
  if (!next || !/^[^.\s]+(?:\.[^.\s]+)*$/.test(next)) throw new Error('Remote cursor paging needs next: the response property that holds the next cursor.');

  return { kind, parameter, next, ...maxPages };
}

export function withQueryParameter(url: string, name: string, value: string): string {
  const parsed = new URL(url);
  const named = (part: string): boolean => {
    try {
      return decodeURIComponent(part.split('=')[0].replace(/\+/g, ' ')) === name;
    }
    catch {
      return false;
    }
  };
  const kept = parsed.search.slice(1).split('&').filter(part => part && !named(part));

  parsed.search = [...kept, `${encodeURIComponent(name)}=${encodeURIComponent(value)}`].join('&');

  return parsed.href;
}

function nextCursor(root: unknown, path: string): string | undefined {
  let value: unknown = root;

  for (const key of path.split('.')) {
    value = value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, key) ? Reflect.get(value, key) : undefined;
  }

  if (value === undefined || value === null || value === '' || value === false) return undefined;
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`Remote paging next property ${path} must hold text or a number.`);

  return String(value);
}

interface PageRows {
  count: number;
  root?: unknown;
}

function pageCollector(format: DataFileFormat, table: string, limits: TabularParseLimits, options: TabularParseOptions) {
  const jsonRows: JsonValue[] = [];
  const csvRows: (readonly TabularValue[])[] = [];
  let csvFirst: TabularDocument<CsvFormat> | undefined;

  return {
    add(text: string): PageRows {
      if (format === 'json') {
        const { root, rows } = readJsonRows(text, table, options.rowProperty);

        appendAll(jsonRows, rows);

        return { count: rows.length, root };
      }

      if (!text.trim()) return { count: 0 };
      const document = parseCsv(text, table, limits);

      csvFirst ??= document;
      const headers = csvFirst.columns;

      if (headers.length !== document.columns.length || headers.some(({ name }, index) => document.columns[index].name !== name)) {
        throw new Error('Remote CSV pages have different columns.');
      }

      appendAll(csvRows, document.rows);

      return { count: document.rows.length };
    },
    finish(): TabularDocument {
      if (format === 'json') return pagedJsonDocument(jsonRows, table, limits, options.emptyColumns);
      if (!csvFirst) throw new Error('Remote CSV paging returned no header row.');

      if (csvRows.length === csvFirst.rows.length) return csvFirst;
      const source = serializeCsv(csvFirst, csvRows, limits);

      return { ...csvFirst, rows: csvRows, source, sourceBytes: dataFileUtf8ByteLength(source, table) };
    },
  };
}

export async function downloadRemotePages(url: string, paging: RemotePaging, format: DataFileFormat, table: string, limits: TabularParseLimits, fetchPage: FetchRemotePage,
  options: TabularParseOptions = {}, signal?: AbortSignal): Promise<TabularDocument> {
  const pages = pageCollector(format, table, limits, options);
  let rows = 0;
  let bytes = 0;
  let pageSize: number | undefined;
  let cursor: string | undefined;
  const cursors = new Set<string>();

  for (let index = 0; index !== paging.maxPages; index++) {
    if (signal?.aborted) throw new Error('Remote download canceled.');
    const value = paging.kind === 'offset' ? String(rows) : paging.kind === 'page' ? String(index + 1) : cursor;
    const page = await fetchPage(value === undefined ? url : withQueryParameter(url, paging.parameter, value), limits.maxFileBytes - bytes);

    bytes += page.byteLength;
    checkDataFileSize(table, bytes, limits);
    const { count, root } = pages.add(decodeDataFileText(page, table, limits));

    rows += count;

    if (paging.kind === 'cursor') {
      const next = nextCursor(root, paging.next);

      if (next === undefined) break;
      if (cursors.has(next)) throw new Error('Remote paging returned the same cursor twice.');
      cursors.add(next);
      cursor = next;
      continue;
    }

    if (count === 0 || (pageSize !== undefined && count < pageSize)) break;
    pageSize ??= count;
  }

  return pages.finish();
}
