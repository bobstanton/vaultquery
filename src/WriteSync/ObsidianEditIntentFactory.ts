import { TASK_PRIORITY_EMOJIS } from '../utils/TaskMetadataParser';
import { assertNotePath, renamedNotePath } from './NoteFileEdits';
import { assertFileDeletionAllowed } from './FileWriteOperations';
import { writtenValueType } from '../utils/FrontmatterValueParser';
import { appendAll } from '../utils/ArrayUtils';
import type { App } from 'obsidian';
import { generateFileLink, formatWikiLink } from '../utils/MarkdownLinkUtils';
import { stringifyYaml } from 'obsidian';
import { normalizeTagName } from '../utils/TagSyntax';
import { logger as rootLogger } from '../utils/logger';
import { asNum, asStr, readLocationFields } from './types';
import { isMarkdownTableTarget } from '../Services/PreviewService';
import { formatUnknownValue, isValidIsoDate } from '../utils/ResultFormatUtils';
import { ContentLocationService } from '../Services/ContentLocationService';
import { INSERT_NEW_LINE } from '../EditPlanner';
import { getPropertyColumns, propertyViewKey, type PropertyColumn } from '../utils/PropertyViewUtils';
import { applyPropertyMutations, type PropertyMutation } from './PropertyMutations';
import { isOneOf, textValue } from '../Database/QueryValues';

import type { PreviewResult } from '../Services/PreviewService';
import type { ObsidianEditIntent } from './ObsidianEditIntent';
import type { HeadingRow, ListItemRow, Range, TaskRow } from '../Services/ContentLocationService';

const logger = rootLogger.scope('WriteSync');
const LIST_TYPES = ['bullet', 'number'] as const;

type QueryDescendants = (rows: Record<string, unknown>[]) => Promise<Record<string, unknown>[]>;
type QueryDatabase = (sql: string, params?: (string | number | null)[]) => Promise<Record<string, unknown>[]>;
type ReadNoteContent = (path: string) => Promise<string | null>;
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

    const valueType = asStr(row.value_type, null) ?? asStr(row.type, null);

    return { type: 'setProperty', path, key, previousKey, value: asStr(row.value), valueType,
      arrayIndex: writtenValueType(valueType) === 'list' ? undefined : arrayIndex };
  });
}

function notePropertyEdits(path: string, columns: PropertyColumn[], after: Row, before?: Row): PropertyMutation[] {
  const edits: PropertyMutation[] = [];

  for (const [field, value] of Object.entries(after)) {
    if (NOTES_CORE_COLUMNS.includes(field) || value === before?.[field] || !before && value == null) continue;
    const key = propertyViewKey(columns, field);

    edits.push(value == null ? { type: 'deleteProperty', path, key }
      : { type: 'setProperty', path, key, value: formatUnknownValue(value), valueType: key === 'tags' ? 'list' : null });
  }

  return edits;
}

async function createNoteIntents(previewResult: PreviewResult, allowDeleteNotes: boolean, queryDatabase: QueryDatabase): Promise<ObsidianEditIntent[]> {
  if (previewResult.op === 'delete') {
    assertFileDeletionAllowed(allowDeleteNotes);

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

      assertNotePath(path);
      let content = asStr(row.content);

      const title = asStr(row.title, null);

      if (!content && title) {
        content = `# ${title}\n\n`;
      }

      if (isFromPropertiesView) {
        const edits = notePropertyEdits(path, propertyColumns, row);

        if (edits.length > 0) {
          const properties = {};

          applyPropertyMutations(properties, edits);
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

export async function createDirectlyApplicableIntents(app: App, previewResult: PreviewResult, allowDeleteNotes: boolean, queryListItemDescendants: QueryDescendants, queryDatabase: QueryDatabase, readNoteContent: ReadNoteContent): Promise<IntentCreationResult | null> {
  const warnings: string[] = [];
  const intents: ObsidianEditIntent[] = [];

  for (const result of previewResult.multiResults ?? [previewResult]) {
    if (isMarkdownTableTarget(result.table)) continue;
    if (!DIRECT_TABLES.has(result.table)) return null;

    appendAll(intents, await createIntentsForResult(app, result, allowDeleteNotes, queryListItemDescendants, queryDatabase, readNoteContent, warnings));
  }

  return { intents, warnings };
}

async function createIntentsForResult(app: App, previewResult: PreviewResult, allowDeleteNotes: boolean, queryListItemDescendants: QueryDescendants, queryDatabase: QueryDatabase, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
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

  if (previewResult.table === 'tags') {
    return await createTagIntents(app, previewResult, readNoteContent, warnings);
  }

  if (previewResult.table === 'links') {
    return await createLinkIntents(app, previewResult, readNoteContent, warnings);
  }

  return createPropertyIntents(previewResult);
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
        content: asStr(afterRow.content)
      });
    }

    if (propertyColumns) appendAll(intents, notePropertyEdits(path, propertyColumns, afterRow, beforeRow));
  }

  return intents;
}

async function createTagIntents(app: App, previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
  if (previewResult.op === 'insert') {
    return await createTagInsertIntents(previewResult, readNoteContent, warnings);
  }

  if (previewResult.op === 'update' || previewResult.op === 'delete') {
    return await createTagPatchIntents(app, previewResult, readNoteContent, warnings);
  }

  return [];
}

// Insert builders pass allowEmptyBaseline: an empty file is a legitimate
// insert target, while update/delete builders also skip empty files (nothing
// can be located in them). Files that cannot be read at all are always
// skipped, with a user-visible warning. Intents are only produced when the
// mutation actually changed something.
async function createContentPatchIntents<T>(entriesByPath: Map<string, T[]>, readNoteContent: ReadNoteContent,
  mutateContent: (content: string, entries: T[], warn: (message: string) => void, path: string) => string,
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

    const content = mutateContent(baselineContent, entries, warn, path);

    if (content === baselineContent) {
      continue;
    }

    intents.push({ type: 'replaceNoteContent', path, content, baselineContent });
  }

  return intents;
}

async function createTagPatchIntents(app: App, previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
  const deleting = previewResult.op === 'delete';
  const yaml = new Map<string, Map<string, string | null>>();
  const changesByPath = new Map<string, Array<{ tag: string; replacement: string; lineNumber: number | null }>>();

  for (const [index, before] of previewResult.before.entries()) {
    const after = previewResult.after[index];

    if (!deleting && (!after || before.tag_name === after.tag_name)) continue;
    const replacement = deleting ? '' : normalizeTagName(asStr(after.tag_name));
    const path = asStr(deleting ? before.path : after.path);

    if (before.line_number === null) {
      const changes = yaml.get(path) ?? new Map<string, string | null>();

      changes.set(asStr(before.tag_name).replace(/^#/, '').toLowerCase(), deleting ? null : replacement.slice(1));
      yaml.set(path, changes);
      continue;
    }

    const changes = changesByPath.get(path) ?? [];

    changes.push({ tag: asStr(before.tag_name), replacement,
      lineNumber: asNum(before.line_number, null) });
    changesByPath.set(path, changes);
  }

  const intents = await createContentPatchIntents(changesByPath, readNoteContent, (content, changes, warn, path) => {
    const cache = app.metadataCache?.getCache?.(path);
    const used = new Set<number>();
    const edits: { start: number; end: number; replacement: string }[] = [];

    for (const { tag, lineNumber, replacement } of changes) {
      const matches = cache?.tags?.filter(entry => entry.tag === tag && entry.position.start.line + 1 === lineNumber) ?? [];
      const pos = matches.find(entry => !used.has(entry.position.start.offset))?.position;

      if (matches.length > 1 && matches.length !== changes.filter(change => change.tag === tag && change.lineNumber === lineNumber).length) {
        throw new Error('Ambiguous tag occurrence in ' + path);
      }

      if (!pos || content.slice(pos.start.offset, pos.end.offset) !== tag ||
        (pos.start.col !== undefined && pos.start.offset - pos.start.col !== ContentLocationService.getLineStartOffset(content, pos.start.line))) {
        warn('could not find tag ' + tag + ' on line ' + lineNumber + '; edit skipped');
        continue;
      }

      used.add(pos.start.offset);
      let end = pos.end.offset;

      if (deleting && /^[ \t]#/.test(content.slice(end, end + 2))) end++;

      edits.push({ start: pos.start.offset, end, replacement });
    }

    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      content = content.slice(0, edit.start) + edit.replacement + content.slice(edit.end);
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
    const tagName = normalizeTagName(asStr(row.tag_name));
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
    return await createLinkUpdateIntents(app, previewResult, readNoteContent, warnings);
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

function renderUpdatedLink(app: App, path: string, link: LinkRowFields, target: string, text: string): string {
  const markdown = link.original?.match(/^\[[^\]]*\](\(.*\))$/);

  if (!markdown) return formatWikiLink(target, text);
  if (link.target === target) return `[${text}]${markdown[1]}`;
  if (/^(?:[a-z][\w+.-]*:|#)/i.test(target)) return `[${text}](${target})`;

  return generateFileLink(app, target, path, '', text);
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

async function createLinkUpdateIntents(app: App, previewResult: PreviewResult, readNoteContent: ReadNoteContent, warnings: string[]): Promise<ObsidianEditIntent[]> {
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
        replacement: renderUpdatedLink(app, path, link, asStr(after.link_target), asStr(after.link_text))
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
      if (!isValidIsoDate(asStr(value))) throw new Error('Invalid task date.');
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

    if (previewResult.op === 'insert') {
      heading.line_number ??= INSERT_NEW_LINE;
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
    id: asNum(row.id, -1),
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
