import { TASK_PRIORITY_EMOJIS } from '../utils/TaskMetadataParser';
import { renamedNotePath } from './NoteFileEdits';
import { appendAll } from '../utils/ArrayUtils';
import type { App } from 'obsidian';
import { generateFileLink, formatWikiLink } from '../utils/MarkdownLinkUtils';
import { stringifyYaml } from 'obsidian';
import { createRowColumnKey, createTableKey, escapeRegex, parseTableKey, processEscapeSequences } from '../utils/StringUtils';
import { TAG_NAME_CHARACTER } from '../utils/TagSyntax';
import { logger as rootLogger } from '../utils/logger';
import { asNum, asStr, readLocationFields } from './types';
import { appendCellsFromTableRows } from './TableUtils';
import { formatUnknownValue } from '../utils/ResultFormatUtils';
import { ContentLocationService } from '../Services/ContentLocationService';
import { INSERT_NEW_LINE } from '../EditPlanner';
import { getPropertyColumns, propertyViewKey } from '../utils/PropertyViewUtils';
import { convertWrittenValue } from '../utils/FrontmatterValueParser';
import { isOneOf, numberValue, textValue } from '../Database/QueryValues';

import type { PreviewResult } from '../Services/PreviewService';
import type { ObsidianEditIntent } from './ObsidianEditIntent';
import type { HeadingRow, ListItemRow, Range, TableCellRow, TaskRow } from '../Services/ContentLocationService';

const logger = rootLogger.scope('WriteSync');
const LIST_TYPES = ['bullet', 'number'] as const;

export const NOTE_DELETION_DISABLED = 'DELETE FROM notes is disabled. Enable "Allow file deletion" in VaultQuery settings to delete files.';

type QueryDescendants = (rows: Record<string, unknown>[]) => Promise<Record<string, unknown>[]>;
type QueryDatabase = (sql: string, params?: (string | number | null)[]) => Promise<Record<string, unknown>[]>;
type ReadNoteContent = (path: string) => Promise<string | null>;
type TableCellMapByTable = Map<string, Map<string, TableCellRow>>;
type TableCellKeySetByTable = Map<string, Set<string>>;
type NewRowsByTable = Map<string, TableCellRow[]>;
type Row = Record<string, unknown>;

export interface IntentCreationResult {
  intents: ObsidianEditIntent[];
  warnings: string[];
}

const DIRECT_TABLES = new Set([
  'notes',
  'notes_with_properties',
  'properties',
  'tasks',
  'tasks_view',
  'headings',
  'headings_view',
  'list_items',
  'list_items_view',
  'table_cells',
  'table_rows',
  'tags',
  'links'
]);

const NOTES_CORE_COLUMNS = ['path', 'title', 'content', 'created', 'modified', 'size'];

function createPropertyIntents(result: PreviewResult): ObsidianEditIntent[] {
  const rows = result.op === 'delete' ? result.before : result.after;

  return rows.map((row, index) => {
    const path = asStr(row.path);
    const key = asStr(row.key);
    const arrayIndex = typeof row.array_index === 'number' ? row.array_index : undefined;

    if (result.op === 'delete') return { type: 'deleteProperty', path, key, arrayIndex };
    const original = result.before[index];
    const previousKey = original && original.key !== key ? asStr(original.key) : undefined;

    if (previousKey && arrayIndex !== undefined) throw new Error('List keys are read-only.');

    return { type: 'setProperty', path, key, previousKey, arrayIndex,
      value: asStr(row.value), valueType: asStr(row.value_type, null) ?? asStr(row.type, null) };
  });
}

async function createNoteIntents(previewResult: PreviewResult, allowDeleteNotes: boolean, queryDatabase: QueryDatabase): Promise<ObsidianEditIntent[]> {
  if (previewResult.op === 'delete') {
    if (!allowDeleteNotes) {
      throw new Error(NOTE_DELETION_DISABLED);
    }

    return previewResult.before.map(row => ({
      type: 'deleteNote',
      path: asStr(row.path)
    }));
  }

  if (previewResult.op === 'update') {
    return createNoteUpdateIntents(previewResult, queryDatabase);
  }

  if (previewResult.op === 'insert') {
    const isFromPropertiesView = previewResult.table === 'notes_with_properties';
    const propertyColumns = isFromPropertiesView ? await readPropertyColumns(queryDatabase) : [];

    return previewResult.after.map(row => {
      const path = asStr(row.path);
      let content = processEscapeSequences(asStr(row.content));

      const title = asStr(row.title, null);

      if (!content && title) {
        content = `# ${title}\n\n`;
      }

      if (isFromPropertiesView) {
        const properties: Record<string, unknown> = {};

        for (const [key, value] of Object.entries(row)) {
          if (!NOTES_CORE_COLUMNS.includes(key) && value !== null && value !== undefined) {
            const originalKey = propertyViewKey(propertyColumns, key);

            properties[originalKey] = convertWrittenValue(formatUnknownValue(value), null);
          }
        }

        if (Object.keys(properties).length > 0) {
          const frontmatterYaml = stringifyYaml(properties).trimEnd();
          const frontmatter = ["---", frontmatterYaml, "---", "", ""].join("\n");

          content = frontmatter + content;
        }
      }

      return { type: 'createNote', path, content };
    });
  }

  return [];
}

function canDirectlyApplyPreviewResult(previewResult: PreviewResult): boolean {
  if (previewResult.op === 'multi') {
    return previewResult.multiResults?.every(canDirectlyApplyPreviewResult) ?? false;
  }

  return DIRECT_TABLES.has(previewResult.table);
}

export async function createDirectlyApplicableIntents(app: App, previewResult: PreviewResult, allowDeleteNotes: boolean, queryListItemDescendants: QueryDescendants, queryDatabase: QueryDatabase, readNoteContent: ReadNoteContent): Promise<IntentCreationResult | null> {
  if (!canDirectlyApplyPreviewResult(previewResult)) {
    return null;
  }

  const warnings: string[] = [];
  const intents = await createIntentsForResult(app, previewResult, allowDeleteNotes, queryListItemDescendants, queryDatabase, readNoteContent, warnings);

  if (!intents) {
    return null;
  }

  return { intents, warnings };
}

async function createIntentsForResult(app: App, previewResult: PreviewResult, allowDeleteNotes: boolean, queryListItemDescendants: QueryDescendants, queryDatabase: QueryDatabase, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[] | null> {
  if (previewResult.op === 'multi') {
    return await createMultiStatementIntents(app, previewResult, allowDeleteNotes, queryListItemDescendants, queryDatabase, readNoteContent, warnings);
  }

  if (previewResult.table === 'notes' || previewResult.table === 'notes_with_properties') {
    return createNoteIntents(previewResult, allowDeleteNotes, queryDatabase);
  }

  if (previewResult.table === 'tasks' || previewResult.table === 'tasks_view') {
    return createTaskIntents(previewResult, warnings);
  }

  if (previewResult.table === 'headings' || previewResult.table === 'headings_view') {
    return createHeadingIntents(previewResult, warnings);
  }

  if (previewResult.table === 'list_items' || previewResult.table === 'list_items_view') {
    if (previewResult.table === 'list_items_view' && previewResult.op === 'delete') {
      const rowsToDelete = await queryListItemDescendants(previewResult.before);

      return createListItemIntents({ ...previewResult, before: rowsToDelete }, warnings);
    }

    return createListItemIntents(previewResult, warnings);
  }

  if (previewResult.table === 'table_cells' || previewResult.table === 'table_rows') {
    return await createTableRewriteIntents(previewResult, queryDatabase, warnings);
  }

  if (previewResult.table === 'tags') {
    return await createTagIntents(previewResult, readNoteContent, warnings);
  }

  if (previewResult.table === 'links') {
    return await createLinkIntents(app, previewResult, readNoteContent, warnings);
  }

  return createPropertyIntents(previewResult);
}

async function createMultiStatementIntents(app: App, previewResult: PreviewResult, allowDeleteNotes: boolean, queryListItemDescendants: QueryDescendants, queryDatabase: QueryDatabase, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[] | null> {
  const intents: ObsidianEditIntent[] = [];
  const changedCellsByTable: TableCellMapByTable = new Map();
  const deletedCellsByTable: TableCellKeySetByTable = new Map();
  const affectedTables = new Set<string>();
  const newRowsByTable: NewRowsByTable = new Map();

  for (const result of previewResult.multiResults ?? []) {
    if (result.table === 'table_cells') {
      collectTableCellStatement(result, changedCellsByTable, deletedCellsByTable, affectedTables, warnings);
      continue;
    }

    if (result.table === 'table_rows' && result.op === 'insert') {
      await appendCellsFromTableRows(
        result.after,
        affectedTables,
        newRowsByTable,
        async (path, tableIndex) => {
          return await queryMaxTableRow(queryDatabase, path, tableIndex);
        }
      );

      continue;
    }

    const resultIntents = await createIntentsForResult(app, result, allowDeleteNotes, queryListItemDescendants, queryDatabase, readNoteContent, warnings);

    if (!resultIntents) {
      return null;
    }

    appendAll(intents, resultIntents);
  }

  const tableCells = await buildMultiStatementTableCells(affectedTables, changedCellsByTable, deletedCellsByTable, newRowsByTable, queryDatabase, warnings);

  appendAll(intents, createTableRewriteIntentsFromCells(tableCells));

  return intents;
}

function collectTableCellStatement(previewResult: PreviewResult, changedCellsByTable: TableCellMapByTable, deletedCellsByTable: TableCellKeySetByTable, affectedTables: Set<string>, warnings: string[]): void {
  if (previewResult.op === 'delete') {
    for (const cell of convertRows(previewResult.before, row => toTableCellRow(row, warnings))) {
      const tableKey = createTableKey(cell.path, cell.table_index);
      const cellKey = createRowColumnKey(cell.row_index, cell.column_name);
      const deletedCells = deletedCellsByTable.get(tableKey) || new Set<string>();

      deletedCells.add(cellKey);
      deletedCellsByTable.set(tableKey, deletedCells);
      affectedTables.add(tableKey);
    }

    return;
  }

  for (const cell of convertRows(previewResult.after, row => toTableCellRow(row, warnings))) {
    const tableKey = createTableKey(cell.path, cell.table_index);
    const cellKey = createRowColumnKey(cell.row_index, cell.column_name);
    const tableCells = changedCellsByTable.get(tableKey) || new Map<string, TableCellRow>();

    tableCells.set(cellKey, cell);
    changedCellsByTable.set(tableKey, tableCells);
    deletedCellsByTable.get(tableKey)?.delete(cellKey);
    affectedTables.add(tableKey);
  }
}

function mergeExistingCells(existingCellRows: TableCellRow[], changedCells: Map<string, TableCellRow>, deletedCells: Set<string>): TableCellRow[] {
  const mergedCells: TableCellRow[] = [];

  for (const existingCell of existingCellRows) {
    const cellKey = createRowColumnKey(existingCell.row_index, existingCell.column_name);

    if (deletedCells.has(cellKey)) {
      continue;
    }

    mergedCells.push(changedCells.get(cellKey) ?? existingCell);
  }

  return mergedCells;
}

async function buildMultiStatementTableCells(affectedTables: Set<string>, changedCellsByTable: TableCellMapByTable,
  deletedCellsByTable: TableCellKeySetByTable, newRowsByTable: NewRowsByTable, queryDatabase: QueryDatabase, warnings: string[]): Promise<TableCellRow[]> {
  const allTableCells: TableCellRow[] = [];

  for (const tableKey of affectedTables) {
    const { path, tableIndex } = parseTableKey(tableKey);
    const changedCells = changedCellsByTable.get(tableKey) || new Map<string, TableCellRow>();
    const deletedCells = deletedCellsByTable.get(tableKey) || new Set<string>();
    const existingCellRows = await queryExistingTableCells(path, tableIndex, queryDatabase, warnings);

    appendAll(allTableCells, mergeExistingCells(existingCellRows, changedCells, deletedCells));

    const newRows = newRowsByTable.get(tableKey);

    if (newRows) {
      appendAll(allTableCells, newRows);
    }
  }

  return allTableCells;
}

async function readPropertyColumns(queryDatabase: QueryDatabase) {
  const rows = await queryDatabase('SELECT DISTINCT key FROM properties ORDER BY key');

  return getPropertyColumns(rows.map(row => textValue(row.key)));
}

async function createNoteUpdateIntents(previewResult: PreviewResult, queryDatabase: QueryDatabase): Promise<ObsidianEditIntent[]> {
  const intents: ObsidianEditIntent[] = [];
  const propertyColumns = previewResult.table === 'notes_with_properties' ? await readPropertyColumns(queryDatabase) : undefined;

  for (let i = 0; i < previewResult.after.length; i++) {
    const afterRow = previewResult.after[i];
    const beforeRow = previewResult.before[i];
    const path = asStr(afterRow.path);

    const destination = beforeRow && afterRow.title !== beforeRow.title ? renamedNotePath(path, afterRow.title) : undefined;
    const modified = beforeRow && afterRow.modified !== beforeRow.modified ? afterRow.modified : undefined;

    if (modified !== undefined && (typeof modified !== 'number' || !Number.isSafeInteger(modified) || modified <= 0 || modified > 8640000000000000)) {
      throw new Error('Modified must be a timestamp in milliseconds.');
    }

    if (destination || modified !== undefined) intents.push({ type: 'editNoteFile', path, destination, modified });

    if (afterRow.content !== undefined && afterRow.content !== beforeRow?.content) {
      intents.push({
        type: 'replaceNoteBody',
        path,
        content: processEscapeSequences(asStr(afterRow.content))
      });
    }

    if (!propertyColumns) continue;

    for (const [key, afterValue] of Object.entries(afterRow)) {
      if (NOTES_CORE_COLUMNS.includes(key)) {
        continue;
      }

      const beforeValue = beforeRow?.[key];

      if (afterValue === beforeValue) {
        continue;
      }

      const originalKey = propertyViewKey(propertyColumns, key);

      if (afterValue === null || afterValue === undefined) {
        intents.push({ type: 'deleteProperty', path, key: originalKey });
      }
      else {
        intents.push({ type: 'setProperty', path, key: originalKey, value: formatUnknownValue(afterValue), valueType: null });
      }
    }
  }

  return intents;
}

async function createTagIntents(previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
  if (previewResult.op === 'insert') {
    return await createTagInsertIntents(previewResult, readNoteContent, warnings);
  }

  if (previewResult.op === 'update' || previewResult.op === 'delete') {
    return await createTagPatchIntents(previewResult, readNoteContent, warnings);
  }

  return [];
}

// Insert builders pass allowEmptyBaseline: an empty file is a legitimate
// insert target, while update/delete builders also skip empty files (nothing
// can be located in them). Files that cannot be read at all are always
// skipped, with a user-visible warning. Intents are only produced when the
// mutation actually changed something.
async function createContentPatchIntents<T>(entriesByPath: Map<string, T[]>, readNoteContent: ReadNoteContent,
  mutateContent: (content: string, entries: T[], warn: (message: string) => void) => string,
  warnings: string[], allowEmptyBaseline?: boolean): Promise<ObsidianEditIntent[]> {
  const intents: ObsidianEditIntent[] = [];

  for (const [path, entries] of entriesByPath) {
    const warn = (message: string): void => {
      warnings.push(`${path}: ${message}`);
    };

    const baselineContent = await readNoteContent(path);

    if (baselineContent === null) {
      warn(`skipped ${entries.length} change(s): file could not be read`);
      continue;
    }

    if (!allowEmptyBaseline && !baselineContent) {
      warn(`skipped ${entries.length} change(s): file is empty`);
      continue;
    }

    const content = mutateContent(baselineContent, entries, warn);

    if (content === baselineContent) {
      continue;
    }

    intents.push({ type: 'replaceNoteContent', path, content, baselineContent });
  }

  return intents;
}

// A slash continues a nested tag, so a parent tag must not match its prefix.
const TAG_BOUNDARY = `(?!${TAG_NAME_CHARACTER})`;
const TAG_NAME = new RegExp('^#' + TAG_NAME_CHARACTER + '+$');

function replaceTagOnLine(content: string, pattern: RegExp, lineNumber: number | null, replacement: string): string | null {
  if (lineNumber == null || lineNumber < 1) {
    return null;
  }

  const lines = content.split('\n');

  if (lineNumber > lines.length) {
    return null;
  }

  const line = lines[lineNumber - 1];

  if (!pattern.test(line)) {
    return null;
  }

  lines[lineNumber - 1] = line.replace(pattern, replacement);

  return lines.join('\n');
}

async function createTagPatchIntents(previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
  const deleting = previewResult.op === 'delete';
  const yaml = new Map<string, Map<string, string | null>>();
  const changesByPath = new Map<string, Array<{ tag: string; replacement: string; lineNumber: number | null }>>();

  for (const [index, before] of previewResult.before.entries()) {
    const after = previewResult.after[index];

    if (!deleting && (!after || before.tag_name === after.tag_name)) continue;
    if (!deleting && !TAG_NAME.test(asStr(after.tag_name))) throw new Error('Invalid tag name.');
    const path = asStr(deleting ? before.path : after.path);

    if (before.line_number === null) {
      const changes = yaml.get(path) ?? new Map<string, string | null>();

      changes.set(asStr(before.tag_name).replace(/^#/, '').toLowerCase(), deleting ? null : asStr(after.tag_name).replace(/^#/, ''));
      yaml.set(path, changes);
      continue;
    }

    const changes = changesByPath.get(path) ?? [];

    changes.push({ tag: asStr(before.tag_name), replacement: deleting ? '' : asStr(after.tag_name),
      lineNumber: asNum(before.line_number, null) });
    changesByPath.set(path, changes);
  }

  const intents = await createContentPatchIntents(changesByPath, readNoteContent, (content, changes, warn) => {
    for (const change of changes) {
      const pattern = new RegExp(escapeRegex(change.tag) + (deleting ? '(\\s?)' : '') + TAG_BOUNDARY);
      const next = replaceTagOnLine(content, pattern, change.lineNumber, change.replacement);

      if (next === null) {
        warn(`could not find tag ${change.tag} on line ${change.lineNumber ?? '?'}; ${deleting ? 'delete' : 'change'} skipped`);
        continue;
      }

      content = next;
    }

    return content;
  }, warnings);

  for (const [path, changes] of yaml) intents.push({ type: 'editFrontmatterTags', path, changes });

  return intents;
}

async function createTagInsertIntents(previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
  const inlineTagsByPath = new Map<string, Array<{ tagName: string; lineNumber: number; insertPosition: string }>>();
  const frontmatterTagsByPath = new Map<string, string[]>();

  for (const row of previewResult.after) {
    const path = asStr(row.path);
    let tagName = asStr(row.tag_name);

    if (!tagName.startsWith('#')) {
      tagName = '#' + tagName;
    }

    const lineNumber = asNum(row.line_number, null);
    const insertPosition = asStr(row.insert_position, 'new_line');

    if (lineNumber !== null) {
      const tags = inlineTagsByPath.get(path) || [];

      tags.push({ tagName, lineNumber, insertPosition });
      inlineTagsByPath.set(path, tags);
    }
    else {
      const tags = frontmatterTagsByPath.get(path) || [];

      tags.push(tagName.slice(1));
      frontmatterTagsByPath.set(path, tags);
    }
  }

  const intents = await createContentPatchIntents(inlineTagsByPath, readNoteContent, (content, newTags) => insertLineItems(content, newTags.map(tag => ({
      value: tag.tagName,
      lineNumber: tag.lineNumber,
      insertPosition: tag.insertPosition
    }))), warnings, true);

  for (const [path, newTags] of frontmatterTagsByPath) {
    intents.push({ type: 'editFrontmatterTags', path, add: newTags });
  }

  return intents;
}

async function createLinkIntents(app: App, previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
  // Frontmatter link rows describe YAML property values, not body markup; the
  // markdown rewrite below would edit the wrong part of the file for them.
  const touchesFrontmatterLink = [...previewResult.before, ...previewResult.after]
    .some(row => row && row.frontmatter_key != null);

  if (touchesFrontmatterLink) {
    throw new Error('Frontmatter links are read-only through the links table. Update the property via the properties table instead.');
  }

  if (previewResult.op === 'insert') {
    return await createLinkInsertIntents(app, previewResult, readNoteContent, warnings);
  }

  if (previewResult.op === 'update') {
    return await createLinkUpdateIntents(previewResult, readNoteContent, warnings);
  }

  if (previewResult.op === 'delete') {
    return await createLinkDeleteIntents(previewResult, readNoteContent, warnings);
  }

  return [];
}

interface LinkRowFields {
  target: string;
  text: string;
  original: string | null;
  lineNumber: number | null;
  startOffset: number | null;
  endOffset: number | null;
}

function readLinkRowFields(row: Row): LinkRowFields {
  return {
    target: asStr(row.link_target),
    text: asStr(row.link_text),
    original: asStr(row.original, null),
    lineNumber: asNum(row.line_number, null),
    startOffset: asNum(row.start_offset, null),
    endOffset: asNum(row.end_offset, null)
  };
}

function linkCandidates(link: LinkRowFields): string[] {
  if (link.original) {
    return [link.original];
  }

  return [...new Set([formatWikiLink(link.target, link.text), formatWikiLink(link.target, '')])];
}

function locateLink(content: string, link: LinkRowFields): Range | null {
  const candidates = linkCandidates(link);

  if (link.startOffset != null && link.endOffset != null &&
      link.startOffset >= 0 && link.startOffset < link.endOffset && link.endOffset <= content.length) {
    const slice = content.slice(link.startOffset, link.endOffset);

    if (candidates.includes(slice)) {
      return { start: link.startOffset, end: link.endOffset };
    }
  }

  if (link.lineNumber != null && link.lineNumber >= 1) {
    const lineStart = ContentLocationService.getLineStartOffset(content, link.lineNumber - 1);
    const lineEnd = ContentLocationService.getLineEndOffset(content, link.lineNumber - 1);
    const line = content.slice(lineStart, lineEnd);

    for (const candidate of candidates) {
      const index = line.indexOf(candidate);

      if (index >= 0) {
        return { start: lineStart + index, end: lineStart + index + candidate.length };
      }
    }
  }

  for (const candidate of candidates) {
    const first = content.indexOf(candidate);

    if (first >= 0 && content.indexOf(candidate, first + candidate.length) < 0) {
      return { start: first, end: first + candidate.length };
    }
  }

  return null;
}

const MARKDOWN_LINK_PATTERN = /^\[[^\]]*\]\([^)]*\)$/;

function renderUpdatedLink(originalText: string | null, newTarget: string, newText: string): string {
  if (originalText && MARKDOWN_LINK_PATTERN.test(originalText)) {
    return `[${newText}](${newTarget})`;
  }

  return formatWikiLink(newTarget, newText);
}

function describeLink(link: LinkRowFields): string {
  return link.original ?? formatWikiLink(link.target, link.text);
}

function applyLinkReplacements(content: string, replacements: Array<{ link: LinkRowFields; replacement: string }>, warn: (message: string) => void): string {
  const located: Array<{ range: Range; replacement: string; link: LinkRowFields }> = [];

  for (const { link, replacement } of replacements) {
    const range = locateLink(content, link);

    if (!range) {
      warn(`could not locate link ${describeLink(link)}${link.lineNumber != null ? ` on line ${link.lineNumber}` : ''}; change skipped`);
      continue;
    }

    located.push({ range, replacement, link });
  }

  located.sort((a, b) => b.range.start - a.range.start);

  let result = content;
  let previousStart = Number.POSITIVE_INFINITY;

  for (const { range, replacement, link } of located) {
    if (range.end > previousStart) {
      warn(`link ${describeLink(link)} overlaps another edit; change skipped`);
      continue;
    }

    result = result.slice(0, range.start) + replacement + result.slice(range.end);
    previousStart = range.start;
  }

  return result;
}

async function createLinkUpdateIntents(previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
  const linkChangesByPath = new Map<string, Array<{ link: LinkRowFields; replacement: string }>>();

  for (let i = 0; i < previewResult.before.length; i++) {
    const before = previewResult.before[i];
    const after = previewResult.after[i];

    if (!before || !after) {
      continue;
    }

    if (before.link_target !== after.link_target || before.link_text !== after.link_text) {
      const path = asStr(after.path);
      const link = readLinkRowFields(before);
      const changes = linkChangesByPath.get(path) || [];

      changes.push({
        link,
        replacement: renderUpdatedLink(link.original, asStr(after.link_target), asStr(after.link_text))
      });

      linkChangesByPath.set(path, changes);
    }
  }

  return await createContentPatchIntents(linkChangesByPath, readNoteContent,
    (content, changes, warn) => applyLinkReplacements(content, changes, warn), warnings);
}

async function createLinkDeleteIntents(previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
  const linkDeletesByPath = new Map<string, Array<{ link: LinkRowFields; replacement: string }>>();

  for (const row of previewResult.before) {
    const path = asStr(row.path);
    const links = linkDeletesByPath.get(path) || [];

    links.push({ link: readLinkRowFields(row), replacement: '' });
    linkDeletesByPath.set(path, links);
  }

  return await createContentPatchIntents(linkDeletesByPath, readNoteContent,
    (content, links, warn) => applyLinkReplacements(content, links, warn), warnings);
}

async function createLinkInsertIntents(app: App, previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
  const linksByPath = new Map<string, Array<{ value: string; lineNumber: number | null; insertPosition: string }>>();

  for (const row of previewResult.after) {
    const path = asStr(row.path);
    const links = linksByPath.get(path) || [];

    links.push({
      value: generateFileLink(app, asStr(row.link_target), path, '', asStr(row.link_text)),
      lineNumber: asNum(row.line_number, null),
      insertPosition: asStr(row.insert_position, 'new_line')
    });

    linksByPath.set(path, links);
  }

  return await createContentPatchIntents(linksByPath, readNoteContent,
    (content, links) => insertLineItems(content, links), warnings, true);
}

interface LineItem {
  value: string;
  lineNumber: number | null;
  insertPosition: string;
}

function insertLineItems(content: string, items: LineItem[]): string {
  const lines = content.split('\n');
  const itemsWithPosition = items.filter((item): item is LineItem & { lineNumber: number } => item.lineNumber !== null);
  const itemsToAppend = items.filter(item => item.lineNumber === null);

  itemsWithPosition.sort((a, b) => b.lineNumber - a.lineNumber);

  for (const item of itemsWithPosition) {
    const lineIdx = item.lineNumber - 1;

    if (lineIdx >= 0 && lineIdx < lines.length) {
      switch (item.insertPosition) {
        case 'line_start':
          lines[lineIdx] = item.value + ' ' + lines[lineIdx];
          break;
        case 'line_end':
          lines[lineIdx] = lines[lineIdx] + ' ' + item.value;
          break;
        case 'new_line':
        default:
          lines.splice(lineIdx, 0, item.value);
          break;
      }
    }
    else if (lineIdx >= lines.length) {
      while (lines.length < lineIdx) {
        lines.push('');
      }

      lines.push(item.value);
    }
  }

  if (itemsToAppend.length > 0) {
    const values = itemsToAppend.map(item => item.value).join(' ');

    if (lines.length > 0 && lines[lines.length - 1] !== '') {
      lines.push(values);
    }
    else {
      lines[lines.length - 1] = values;
    }
  }

  const nextContent = lines.join('\n');

  return nextContent.endsWith('\n') ? nextContent : nextContent + '\n';
}

async function createTableRewriteIntents(previewResult: PreviewResult, queryDatabase: QueryDatabase, warnings: string[]): Promise<ObsidianEditIntent[] | null> {
  if (previewResult.table === 'table_rows') {
    if (previewResult.op !== 'insert') {
      return null;
    }

    return createTableRewriteIntentsFromCells(await buildCellsForTableRowsInsert(previewResult, queryDatabase, warnings));
  }

  return createTableRewriteIntentsFromCells(await buildCellsForTableCellsOperation(previewResult, queryDatabase, warnings));
}

async function buildCellsForTableRowsInsert(previewResult: PreviewResult, queryDatabase: QueryDatabase, warnings: string[]): Promise<TableCellRow[]> {
  const allCells: TableCellRow[] = [];
  const affectedTables = new Set<string>();
  const newCellsByTable = new Map<string, TableCellRow[]>();

  await appendCellsFromTableRows(
    previewResult.after,
    affectedTables,
    newCellsByTable,
    async (path, tableIndex) => {
      return await queryMaxTableRow(queryDatabase, path, tableIndex);
    }
  );

  for (const tableKey of affectedTables) {
    const { path, tableIndex } = parseTableKey(tableKey);
    const existingCellRows = await queryExistingTableCells(path, tableIndex, queryDatabase, warnings);
    const newCells = newCellsByTable.get(tableKey) || [];
    let insertAtIndex: number | null = null;

    for (const { row_index } of newCells) {
      if (row_index != null && (insertAtIndex === null || row_index < insertAtIndex)) insertAtIndex = row_index;
    }

    for (const cell of existingCellRows) {
      if (insertAtIndex !== null && cell.row_index >= insertAtIndex) {
        cell.row_index = cell.row_index + 1;
      }

      allCells.push(cell);
    }

    appendAll(allCells, newCells);
  }

  return allCells;
}

async function buildCellsForTableCellsOperation(previewResult: PreviewResult, queryDatabase: QueryDatabase, warnings: string[]): Promise<TableCellRow[]> {
  const changedCells = convertRows(previewResult.after, row => toTableCellRow(row, warnings));
  const affectedTables = new Set<string>();

  const rowsForAffectedTables = previewResult.op === 'delete' ? previewResult.before : previewResult.after;

  for (const cell of convertRows(rowsForAffectedTables, row => toTableCellRow(row, warnings))) {
    affectedTables.add(createTableKey(cell.path, cell.table_index));
  }

  const allCells: TableCellRow[] = [];

  for (const tableKey of affectedTables) {
    const { path, tableIndex } = parseTableKey(tableKey);
    const existingCellRows = await queryExistingTableCells(path, tableIndex, queryDatabase, warnings);

    if (previewResult.op === 'update') {
      const changedCellMap = new Map<string, TableCellRow>();

      for (const cell of changedCells) {
        if (cell.path === path && cell.table_index === tableIndex) {
          changedCellMap.set(createRowColumnKey(cell.row_index, cell.column_name), cell);
        }
      }

      appendAll(allCells, mergeExistingCells(existingCellRows, changedCellMap, new Set<string>()));
      continue;
    }

    if (previewResult.op === 'insert') {
      appendAll(allCells, existingCellRows);
      appendAll(allCells, changedCells.filter(cell => cell.path === path && cell.table_index === tableIndex));
      continue;
    }

    if (previewResult.op === 'delete') {
      const deletedCellKeys = new Set<string>();

      for (const cell of convertRows(previewResult.before, row => toTableCellRow(row, warnings))) {
        if (cell.path === path && cell.table_index === tableIndex) {
          deletedCellKeys.add(createRowColumnKey(cell.row_index, cell.column_name));
        }
      }

      appendAll(allCells, mergeExistingCells(existingCellRows, new Map<string, TableCellRow>(), deletedCellKeys));
    }
  }

  return allCells;
}

async function queryExistingTableCells(path: string, tableIndex: number, queryDatabase: QueryDatabase, warnings: string[]): Promise<TableCellRow[]> {
  const rows = await queryDatabase('SELECT * FROM table_cells WHERE path = ? AND table_index = ? ORDER BY row_index, column_name', [path, tableIndex]);

  return convertRows(rows, row => toTableCellRow(row, warnings));
}

async function queryMaxTableRow(queryDatabase: QueryDatabase, path: string, tableIndex: number): Promise<number> {
  const rows = await queryDatabase('SELECT COALESCE(MAX(row_index), -1) as max_row FROM table_cells WHERE path = ? AND table_index = ?', [path, tableIndex]);

  return numberValue(rows[0].max_row) + 1;
}

function createTableRewriteIntentsFromCells(cells: TableCellRow[]): ObsidianEditIntent[] {
  const byTable = new Map<string, TableCellRow[]>();

  for (const cell of cells) {
    const key = createTableKey(cell.path, cell.table_index);
    const tableCells = byTable.get(key) || [];

    tableCells.push(cell);
    byTable.set(key, tableCells);
  }

  return Array.from(byTable.values()).map(tableCells => ({
    type: 'rewriteTable',
    path: tableCells[0].path,
    tableCells
  }));
}

function createTaskIntents(previewResult: PreviewResult, warnings: string[]): ObsidianEditIntent[] {
  if (previewResult.op === 'delete') {
    return convertRows(previewResult.before, row => toTaskRow(row, warnings)).map(task => ({
      type: 'deleteTask',
      path: task.path,
      task
    }));
  }

  const intents: ObsidianEditIntent[] = [];

  for (const row of previewResult.after) {
    const beforeRow = previewResult.before.find(before => before.id === row.id);

    if (row.priority && !TASK_PRIORITY_EMOJIS.some(item => item.priority === String(row.priority).toLowerCase())) {
      throw new Error('Invalid task priority.');
    }

    for (const field of ['due_date','start_date','scheduled_date','created_date','done_date','cancelled_date']) {
      const value = row[field];

      if (!value || value === beforeRow?.[field]) continue;
      const date = new Date(asStr(value));

      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== value) throw new Error('Invalid task date.');
      if (field === 'done_date' && row.status !== 'DONE') throw new Error('Done date requires DONE.');
      if (field === 'cancelled_date' && row.status !== 'CANCELLED') throw new Error('Cancelled date requires CANCELLED.');
    }

    if (beforeRow && row.task_id !== beforeRow.task_id && row.task_id && !/^[\w-]+$/.test(asStr(row.task_id))) throw new Error('Invalid task ID.');
    if (beforeRow && row.depends_on !== beforeRow.depends_on && row.depends_on && !/^[\w-]+(?:,[\w-]+)*$/.test(asStr(row.depends_on))) throw new Error('Invalid task dependencies.');
    if (beforeRow && row.on_completion !== beforeRow.on_completion && row.on_completion && !/^\w+$/.test(asStr(row.on_completion))) throw new Error('Invalid completion action.');
    const task = toTaskRow(row, warnings);

    if (!task) {
      continue;
    }

    if (!beforeRow) {
      if (task.line_number == null) {
        task.line_number = INSERT_NEW_LINE;
      }

      intents.push({
        type: 'insertTask',
        path: task.path,
        task
      });

      continue;
    }

    copyMissingLocationFields(task, beforeRow);

    intents.push({
      type: 'replaceTask',
      path: task.path,
      task
    });
  }

  return intents;
}

function createHeadingIntents(previewResult: PreviewResult, warnings: string[]): ObsidianEditIntent[] {
  if (previewResult.op === 'delete') {
    return convertRows(previewResult.before, row => toHeadingRow(row, warnings)).map(heading => ({
      type: 'deleteHeading',
      path: heading.path,
      heading
    }));
  }

  const intents: ObsidianEditIntent[] = [];

  const key = (row: Row) => row.id ?? JSON.stringify([row.path, row.line_number]);
  const originals = new Map(previewResult.before.map(row => [key(row), row]));

  for (const row of previewResult.after) {
    if (row.level != null && (!Number.isInteger(row.level) || Number(row.level) < 1 || Number(row.level) > 6)) throw new Error('Heading level must be 1 to 6.');
    const heading = toHeadingRow(row, warnings);

    if (!heading) {
      continue;
    }

    if (previewResult.op === 'insert' && heading.line_number == null) {
      heading.line_number = INSERT_NEW_LINE;
    }

    if (heading.line_number === INSERT_NEW_LINE) {
      intents.push({
        type: 'insertHeading',
        path: heading.path,
        heading
      });

      continue;
    }

    const before = originals.get(key(row));

    if (before && before.path === heading.path) {
      copyMissingLocationFields(heading, before);
      heading.original = { level: asNum(before.level, heading.level), heading_text: asStr(before.heading_text, heading.heading_text) };
      heading.line_number = null;
    }

    intents.push({
      type: 'replaceHeading',
      path: heading.path,
      heading
    });
  }

  return intents;
}

function createListItemIntents(previewResult: PreviewResult, warnings: string[]): ObsidianEditIntent[] {
  if (previewResult.op === 'delete') {
    return convertRows(previewResult.before, row => toListItemRow(row, warnings)).map(listItem => ({
      type: 'deleteListItem',
      path: listItem.path,
      listItem
    }));
  }

  if (previewResult.op === 'insert') {
    const intents: ObsidianEditIntent[] = [];

    for (const row of previewResult.after) {
      const listItem = toListItemRow(row, warnings);

      if (!listItem) {
        continue;
      }

      if (listItem.line_number == null) {
        listItem.line_number = INSERT_NEW_LINE;
      }

      intents.push({
        type: 'insertListItem',
        path: listItem.path,
        listItem
      });
    }

    return intents;
  }

  const intents: ObsidianEditIntent[] = [];

  for (const row of previewResult.after) {
    const listItem = toListItemRow(row, warnings);

    if (!listItem) {
      continue;
    }

    const beforeRow = previewResult.before.find(before => before.id === row.id);

    if (beforeRow) {
      copyMissingLocationFields(listItem, beforeRow);
    }

    intents.push({
      type: 'replaceListItem',
      path: listItem.path,
      listItem
    });
  }

  return intents;
}

function convertRows<T>(rows: Row[], convert: (row: Row) => T | null): T[] {
  const converted: T[] = [];

  for (const row of rows) {
    const result = convert(row);

    if (result !== null) {
      converted.push(result);
    }
  }

  return converted;
}

function readRequiredPath(row: Row, converterName: string, warnings: string[]): string | null {
  const path = asStr(row.path);

  if (!path) {
    logger.warn(`ObsidianEditIntentFactory.${converterName}: missing required field "path"`, row);
    warnings.push(`skipped a row with no "path" value (${converterName})`);

    return null;
  }

  return path;
}

function toTaskRow(row: Row, warnings: string[]): TaskRow | null {
  const path = readRequiredPath(row, 'toTaskRow', warnings);

  if (path === null) {
    return null;
  }

  return {
    id: asNum(row.id, -1),
    path,
    task_text: asStr(row.task_text),
    completed: row.completed === 1 ? 1 : 0,
    status: asStr(row.status, null),
    priority: asStr(row.priority, null),
    due_date: asStr(row.due_date, null),
    scheduled_date: asStr(row.scheduled_date, null),
    start_date: asStr(row.start_date, null),
    created_date: asStr(row.created_date, null),
    done_date: asStr(row.done_date, null),
    cancelled_date: asStr(row.cancelled_date, null),
    recurrence: asStr(row.recurrence, null),
    on_completion: asStr(row.on_completion, null),
    task_id: asStr(row.task_id, null),
    depends_on: asStr(row.depends_on, null),
    tags: asStr(row.tags, null),
    ...readLocationFields(row),
    section_heading: asStr(row.section_heading, null)
  };
}

function copyMissingLocationFields(row: { start_offset?: number | null; end_offset?: number | null; anchor_hash?: string | null; block_id?: string | null; }, beforeRow: Row): void {
  const beforeLocation = readLocationFields(beforeRow);

  row.start_offset ??= beforeLocation.start_offset;
  row.end_offset ??= beforeLocation.end_offset;
  row.anchor_hash ??= beforeLocation.anchor_hash;
  row.block_id ??= beforeLocation.block_id;
}

function toHeadingRow(row: Row, warnings: string[]): HeadingRow | null {
  const path = readRequiredPath(row, 'toHeadingRow', warnings);

  if (path === null) {
    return null;
  }

  return {
    path,
    level: asNum(row.level, 1),
    heading_text: asStr(row.heading_text),
    ...readLocationFields(row)
  };
}

function toListItemRow(row: Row, warnings: string[]): ListItemRow | null {
  const path = readRequiredPath(row, 'toListItemRow', warnings);

  if (path === null) {
    return null;
  }

  return {
    id: asNum(row.id, -1),
    path,
    list_index: asNum(row.list_index, 0),
    item_index: asNum(row.item_index, 0),
    parent_index: asNum(row.parent_index, null),
    content: asStr(row.content),
    list_type: isOneOf(LIST_TYPES, row.list_type) ? row.list_type : 'bullet',
    indent_level: asNum(row.indent_level, 0),
    ...readLocationFields(row)
  };
}

function toTableCellRow(row: Row, warnings: string[]): TableCellRow | null {
  const path = readRequiredPath(row, 'toTableCellRow', warnings);

  if (path === null) {
    return null;
  }

  return {
    path,
    table_index: asNum(row.table_index, 0),
    row_index: asNum(row.row_index, 0),
    column_name: asStr(row.column_name),
    cell_value: asStr(row.cell_value),
    start_offset: asNum(row.start_offset, null),
    end_offset: asNum(row.end_offset, null),
    line_number: asNum(row.line_number, null)
  };
}
