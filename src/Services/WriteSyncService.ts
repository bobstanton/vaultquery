import { checkNoteWrite } from './NoteEligibility';
import { App, Notice, getFrontMatterInfo, normalizePath } from 'obsidian';
import { VaultDatabase } from '../Database/DatabaseService';
import { WorkerDatabase } from '../Database/WorkerDatabaseService';
import { INFO_MESSAGES } from '../utils/ErrorMessages';
import { indexedNoteBody } from '../utils/FrontmatterValueParser';
import { checkNoteDestinations } from '../WriteSync/NoteFileEdits';
import { ObsidianEditApplier } from '../WriteSync/ObsidianEditApplier';
import { FilePreviewStaleError } from '../WriteSync/FileWriteTypes';
import { readTextFileSource, replaceNoteBody } from '../WriteSync/FileWriteOperations';
import type { TextFileSource } from '../WriteSync/FileWriteOperations';
import type { IntentCreationResult } from '../WriteSync/ObsidianEditIntentFactory';
import { createDirectlyApplicableIntents } from '../WriteSync/ObsidianEditIntentFactory';
import { expandListItemViewDeletesAsync } from '../WriteSync/ListItemDescendants';
import { readRecord } from '../Database/QueryValues';
import { TableEditPlanner } from '../EditPlanner';
import { logger as rootLogger } from '../utils/logger';
import type { VaultQuerySettings } from '../Settings/Settings';

import type { MarkdownPreview } from './PreviewService';

const logger = rootLogger.scope('WriteSync');

class WriteOperationError extends Error {
  public constructor(message: string, public readonly operation: string, public readonly filePath?: string, public readonly cause?: Error) {
    super(message);
    this.name = 'WriteOperationError';
  }
}

export interface PreparedMarkdownChanges extends IntentCreationResult {
  sources: Map<string, TextFileSource>;
  strict?: boolean;
}

export class WriteSyncService {
  private intentApplier: ObsidianEditApplier;
  private readonly tablePlanner = new TableEditPlanner();

  public constructor(private app: App, private database: VaultDatabase | WorkerDatabase, private settings: VaultQuerySettings) {
    this.intentApplier = new ObsidianEditApplier(this.app, this.queryListItemsByListIndex.bind(this), settings);
  }

  public setDatabase(database: VaultDatabase | WorkerDatabase): void {
    this.database = database;
  }

  private async queryListItemsByListIndex(path: string, listIndex: number): Promise<Array<{ line_number: number | null; item_index: number }>> {
    const results = await this.database.all(
      'SELECT line_number, item_index FROM list_items WHERE path = ? AND list_index = ? ORDER BY item_index',
      [path, listIndex]
    );

    return results.map(row => readRecord(row, { line_number: 'nullableNumber', item_index: 'number' }));
  }

  private async queryDatabase(sql: string, params?: (string | number | null)[]): Promise<Record<string, unknown>[]> {
    return await this.database.all(sql, params);
  }

  private async queryListItemDescendants(rows: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
    return await expandListItemViewDeletesAsync(rows, this.queryDatabase.bind(this));
  }

  public async prepareChanges(previewResult: MarkdownPreview): Promise<PreparedMarkdownChanges> {
    const sources = new Map<string, TextFileSource>();

    const capture = async (path: string, frontmatterOnly = false): Promise<TextFileSource> => {
      path = normalizePath(path);
      const source = sources.get(path) ?? await readTextFileSource(this.app.vault, path, frontmatterOnly);

      sources.set(path, source);

      return source;
    };

    const result = await createDirectlyApplicableIntents(this.app, previewResult, this.settings.allowDeleteNotes,
      this.queryListItemDescendants.bind(this), this.queryDatabase.bind(this), async path => (await capture(path)).content);

    if (!result) throw new WriteOperationError(`Unsupported write target: ${previewResult.table}`, 'preview');

    for (const table of previewResult.markdownTables ?? []) {
      const { path } = table;
      const source = await capture(path);
      const create = result.intents.find(intent => intent.type === 'createNote' && intent.path === path);
      const content = source.content ?? (create?.type === 'createNote' ? create.content : null);

      if (content === null) throw new FilePreviewStaleError(`File is unavailable for the table edit: ${path}`);
      const sections = source.file ? this.app.metadataCache.getFileCache(source.file)?.sections : undefined;
      const edit = this.tablePlanner.planTableEdit({ path, content, warnings: result.warnings }, table, sections);

      if (edit) result.intents.push({ type: 'rewriteTable', path, edit });
    }

    delete previewResult.markdownTables;
    checkNoteDestinations(this.app.vault, result.intents);
    const bodyPaths = new Set(result.intents.filter(intent => intent.type !== 'editFrontmatterTags' && intent.type !== 'setProperty' && intent.type !== 'deleteProperty')
      .map(intent => normalizePath(intent.path)));
    const positioned = new Set<string>();
    const wholeBody = new Set<string>();

    for (const intent of result.intents) {
      const path = normalizePath(intent.path);

      const source = await capture(path, !bodyPaths.has(path));
      const { file } = source;

      if (intent.type !== 'deleteNote') checkNoteWrite(this.settings, path, intent.type === 'createNote' ? intent.content : 0);
      if (intent.type === 'editNoteFile' && intent.destination) checkNoteWrite(this.settings, intent.destination, 0);
      if (intent.type === 'editNoteFile' && intent.modified !== undefined) source.modified = file?.stat.mtime;
      if (file && ('task' in intent || 'heading' in intent || 'listItem' in intent || intent.type === 'replaceNoteContent')) positioned.add(path);
      if (file && intent.type === 'replaceNoteBody') wholeBody.add(path);

      if (intent.type === 'createNote' ? file !== null : file === null
        && !result.intents.some(item => item.type === 'createNote' && normalizePath(item.path) === path)) {
        throw new FilePreviewStaleError(`File creation or deletion conflicts with the preview: ${path}`);
      }
    }

    const existing = [...new Set([...positioned, ...wholeBody])];

    if (existing.length) {
      const rows = await this.database.all('SELECT path,modified,size,content_status,content FROM notes WHERE path IN (SELECT value FROM json_each(?))',
        [JSON.stringify(existing)]);
      const notes = new Map(rows.map(row => [row.path, row]));

      for (const path of existing) {
        const note = notes.get(path);
        const { file, content } = sources.get(path)!;

        if (!note || !file || content === null
          || positioned.has(path) && (note.modified !== file.stat.mtime || note.size !== file.stat.size)
          || (wholeBody.has(path) || note.content_status === 'ready') && note.content !== indexedNoteBody(content, getFrontMatterInfo(content))) {
          throw new FilePreviewStaleError(`The source changed. Reindex ${path} before editing again.`);
        }
      }
    }

    for (const intent of result.intents) {
      if (intent.type !== 'replaceNoteBody') continue;
      const text = sources.get(normalizePath(intent.path))?.content;

      if (text == null) continue;
      checkNoteWrite(this.settings, intent.path, replaceNoteBody(text, intent.content));
    }

    return { ...result, sources };
  }

  public async syncChanges(creationResult: PreparedMarkdownChanges, assertAccess: () => void): Promise<string[]> {
    const { affectedPaths, warnings: applyWarnings } = await this.intentApplier.applyIntents(creationResult.intents, creationResult.sources, assertAccess, creationResult.strict);
    const warnings = [...creationResult.warnings, ...applyWarnings];

    if (warnings.length > 0) logger.warn('Write sync skipped changes', warnings);
    this.showSyncNotice(affectedPaths.length, warnings.length);

    return affectedPaths;
  }

  private showSyncNotice(updatedFileCount: number, skippedChangeCount: number): void {
    const parts: string[] = [];

    if (updatedFileCount > 0) {
      parts.push(INFO_MESSAGES.FILES_UPDATED(updatedFileCount));
    }

    if (skippedChangeCount > 0) {
      parts.push(INFO_MESSAGES.CHANGES_SKIPPED(skippedChangeCount));
    }

    if (parts.length > 0) {
      new Notice('VaultQuery: ' + parts.join('; '), skippedChangeCount > 0 ? 8000 : 3000);
    }
  }
}
