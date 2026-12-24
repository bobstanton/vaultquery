import { moveCompletedTasks } from './MoveCompletedTasks';
import { replaceNoteBody } from '../WriteSync/FileWriteOperations';
import { applyPropertyMutations, type PropertyMutation } from '../WriteSync/PropertyMutations';
import { App, TFile, Notice, normalizePath } from 'obsidian';
import { assertNever } from './TriggerFunctions';
import type { TriggerFunctions, PendingAction, RenameNoteParams, SetContentParams, ReplaceContentParams, UpdateTaskParams, CompleteTaskParams, AddTaskParams, DeleteTaskParams, UpdateHeadingParams, AddHeadingParams, DeleteHeadingParams, UpdateListItemParams, AddListItemParams, DeleteListItemParams, AddTableRowParams, UpdateTableRowParams, SetTableCellParams, DeleteTableRowParams, CreateNoteParams } from './TriggerFunctions';
import { logger as rootLogger } from '../utils/logger';
import { createFileWithFolders, resolveVaultFile } from '../utils/VaultUtils';
import { MarkdownTableUtils } from '../utils/MarkdownTableUtils';
import { ContentLocationService } from '../Services/ContentLocationService';
import type { Range } from '../Services/ContentLocationService';
import { HeadingEditPlanner, ListItemEditPlanner, TableEditPlanner, TaskEditPlanner } from '../EditPlanner';
import type { ListItemRow } from '../EditPlanner';

const logger = rootLogger.scope('Triggers');

interface TriggerServiceDependencies {
  app: App;
  triggerFunctions: TriggerFunctions;
  reindexFile: (path: string) => Promise<void>;
  assertAccess: () => void;
}

const MAX_CASCADE_DEPTH = 10;
const ACTION_BATCH_SIZE = 50;
const MAX_ISSUES_IN_NOTICE = 3;

/**
 * Service for processing pending trigger actions and applying them to files.
 */
const HEADING_CAPTURE = /^(#{1,6})\s+(.*)$/;

const TODO_CHECKBOX = ContentLocationService.statusToCheckbox('TODO') ?? ' ';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface ParsedTaskLine {
  prefix: string;
  checkbox: string;
  spacing: string;
  text: string;
}

function parseTaskLine(line: string): ParsedTaskLine | null {
  const parsed = ContentLocationService.parseTaskLine(line);

  return parsed ? { prefix: `${parsed.indent}${parsed.bullet}${parsed.markerSpacing}[`, checkbox: parsed.checkbox,
    spacing: parsed.spacing, text: parsed.text } : null;
}

type PropertyAction = Extract<PendingAction, { type: 'set_property' | 'remove_property' }>;

function isPropertyAction(action: PendingAction): action is PropertyAction {
  return action.type === 'set_property' || action.type === 'remove_property';
}

export class TriggerService {
  private app: App;
  private triggerFunctions: TriggerFunctions;
  private reindexFile: (path: string) => Promise<void>;
  private headingPlanner: HeadingEditPlanner;
  private listItemPlanner: ListItemEditPlanner;
  private tablePlanner: TableEditPlanner;
  private runIssues: string[] = [];

  public constructor(private readonly deps: TriggerServiceDependencies) {
    this.app = deps.app;
    this.triggerFunctions = deps.triggerFunctions;
    this.reindexFile = deps.reindexFile;

    const contentLocationService = new ContentLocationService(this.app, this.app.metadataCache);

    this.headingPlanner = new HeadingEditPlanner(contentLocationService);
    this.listItemPlanner = new ListItemEditPlanner(contentLocationService);
    this.tablePlanner = new TableEditPlanner();

    this.triggerFunctions.setOnDeferredReady(() => {
      void this.processPendingActions();
    });
  }

  public destroy(): void {
    this.triggerFunctions.clearDeferTimers();
  }

  private reportIssue(action: string, message: string, details?: unknown): void {
    if (details === undefined) {
      logger.warn(`Trigger ${action}: ${message}`);
    } else {
      logger.warn(`Trigger ${action}: ${message}`, details);
    }

    this.runIssues.push(`${action}: ${message}`);
  }

  private showRunIssues(): void {
    if (this.runIssues.length === 0) {
      return;
    }

    const shown = this.runIssues.slice(0, MAX_ISSUES_IN_NOTICE);
    const extra = this.runIssues.length - shown.length;
    const suffix = extra > 0 ? `\n${extra} more (see console)` : '';

    new Notice(`VaultQuery: ${this.runIssues.length} trigger action(s) did not apply:\n${shown.join('\n')}${suffix}`);
    this.runIssues = [];
  }

  private getFile(path: string, action: string): TFile | null {
    this.deps.assertAccess();
    const file = resolveVaultFile(this.app.vault, path);

    if (!file) {
      this.reportIssue(action, `file not found: ${path}`);

      return null;
    }

    return file;
  }

  /**
   * Uses vault.process so a trigger writing to a note that is open in an
   * editor never clobbers concurrent edits with content from a stale read.
   */
  private async transformFile(file: TFile, transform: (content: string) => string | null): Promise<void> {
    await this.app.vault.process(file, (content) => {
      this.deps.assertAccess();

      return transform(content) ?? content;
    });
  }

  /**
   * Process all pending trigger actions.
   * Called after indexing completes.
   *
   * Supports cascading triggers: if a trigger fires during reindex and queues
   * new actions, those are processed in subsequent passes until no more
   * actions are pending.
   */
  public async processPendingActions(throwOnError = false): Promise<void> {
    this.triggerFunctions.clearCurrentDeferKey();

    if (!this.triggerFunctions.hasPendingActions()) {
      return;
    }

    this.runIssues = [];
    const issues = this.runIssues;

    // Set flag to prevent vq_* functions from queuing (but sync handlers can still queue for cascade)
    this.triggerFunctions.setProcessingTriggers(true);

    let cascadeDepth = 0;

    try {
      while (this.triggerFunctions.hasPendingActions() && cascadeDepth < MAX_CASCADE_DEPTH) {
        cascadeDepth++;
        const actions = this.triggerFunctions.getPendingActions();
        const affectedPaths = new Set<string>();

        for (let index = 0; index < actions.length; index++) {
          const action = actions[index];

          if (index && index % ACTION_BATCH_SIZE === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));

          try {
            if (isPropertyAction(action)) {
              const group = [action];

              while (index + 1 < actions.length) {
                const next = actions[index + 1];

                if (!isPropertyAction(next) || next.params.path !== action.params.path) break;
                group.push(next);
                index++;
              }

              await this.applyProperties(action.params.path, group);
              affectedPaths.add(action.params.path);
              continue;
            }

            if (action.type === 'move_completed_tasks') {
              const { path, lineNumber } = action.params;
              const numbers = [lineNumber];

              while (index + 1 < actions.length) {
                const next = actions[index + 1];

                if (next.type !== action.type || next.params.path !== path) break;
                numbers.push(next.params.lineNumber);
                index++;
              }

              const file = this.getFile(path, action.type);

              if (file) {
                await this.transformFile(file, content => moveCompletedTasks(content, numbers));
                affectedPaths.add(path);
              }

              continue;
            }

            const result = await this.executeAction(action);

            if (result.affectedPath) {
              affectedPaths.add(result.affectedPath);
            }
          } catch (error) {
            logger.error('Trigger action failed', action, error);
            this.runIssues.push(`${action.type}: ${errorMessage(error)}`);
          }
        }

        // NOTE: This may fire cascading triggers that queue new actions
        // (e.g., a trigger watching table_cells fires again when a row lands there)
        // Temporarily allow vq_* functions to queue during reindex for cascade support
        this.triggerFunctions.setProcessingTriggers(false);

        for (const path of affectedPaths) {
          try {
            await this.reindexFile(path);
          } catch (error) {
            logger.error('Failed to re-index after trigger action', path, error);
            this.runIssues.push(`re-index ${path}: ${errorMessage(error)}`);
          }
        }

        this.triggerFunctions.setProcessingTriggers(true);
      }

      if (cascadeDepth >= MAX_CASCADE_DEPTH) {
        logger.warn(`Max cascade depth reached ${MAX_CASCADE_DEPTH}. Possible infinite loop in triggers.`);
        this.triggerFunctions.clearPendingActions();
      }
    } finally {
      this.triggerFunctions.setProcessingTriggers(false);
      this.showRunIssues();
    }

    if (throwOnError && issues.length > 0) throw new Error(`Trigger actions failed: ${issues.join('; ')}`);
  }

  private async executeAction(action: Exclude<PendingAction, PropertyAction | { type: 'move_completed_tasks' }>): Promise<{ affectedPath?: string }> {
    switch (action.type) {
      case 'notify':
        new Notice(action.params.message);

        return {};

      case 'rename_note': {
        const newPath = await this.renameNote(action.params);

        return newPath ? { affectedPath: newPath } : {};
      }

      case 'set_content':
        await this.setContent(action.params);

        return { affectedPath: action.params.path };

      case 'replace_content':
        await this.replaceContent(action.params);

        return { affectedPath: action.params.path };

      case 'update_task':
        await this.updateTask(action.params);

        return { affectedPath: action.params.path };

      case 'complete_task':
        await this.setTaskStatus(action.params);

        return { affectedPath: action.params.path };

      case 'add_task':
        await this.addTask(action.params);

        return { affectedPath: action.params.path };

      case 'delete_task':
        await this.deleteTask(action.params);

        return { affectedPath: action.params.path };

      case 'update_heading':
        await this.updateHeading(action.params);

        return { affectedPath: action.params.path };

      case 'add_heading':
        await this.addHeading(action.params);

        return { affectedPath: action.params.path };

      case 'delete_heading':
        await this.deleteHeading(action.params);

        return { affectedPath: action.params.path };

      case 'update_list_item':
        await this.updateListItem(action.params);

        return { affectedPath: action.params.path };

      case 'add_list_item':
        await this.addListItem(action.params);

        return { affectedPath: action.params.path };

      case 'delete_list_item':
        await this.deleteListItem(action.params);

        return { affectedPath: action.params.path };

      case 'add_table_row':
        await this.addTableRow(action.params);

        return { affectedPath: action.params.path };

      case 'update_table_row':
        await this.updateTableRow(action.params);

        return { affectedPath: action.params.path };

      case 'set_table_cell':
        await this.setTableCell(action.params);

        return { affectedPath: action.params.path };

      case 'delete_table_row':
        await this.deleteTableRow(action.params);

        return { affectedPath: action.params.path };

      case 'create_note':
        await this.createNote(action.params);

        return { affectedPath: action.params.path };

      default:
        return assertNever(action);
    }
  }

  private async applyProperties(path: string, actions: PropertyAction[]): Promise<void> {
    const file = this.getFile(path, actions[0].type);

    if (!file) return;
    const edits = actions.map<PropertyMutation>(action => action.type === 'set_property'
      ? { type: 'setProperty', ...action.params, valueType: null }
      : { type: 'deleteProperty', ...action.params });

    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      this.deps.assertAccess();
      applyPropertyMutations(frontmatter, edits);
    });
  }

  private async renameNote({ path, newName }: RenameNoteParams): Promise<string | null> {
    const file = this.getFile(path, 'rename_note');

    if (!file) return null;
    const folder = file.parent?.path || '';
    const extension = file.extension;
    const newPath = folder ? `${folder}/${newName}.${extension}` : `${newName}.${extension}`;

    await this.app.fileManager.renameFile(file, newPath);

    return newPath;
  }

  private async setContent({ path, content }: SetContentParams): Promise<void> {
    const file = this.getFile(path, 'set_content');

    if (!file) return;

    await this.transformFile(file, current => replaceNoteBody(current, content));
  }

  private async replaceContent({ path, search, replacement }: ReplaceContentParams): Promise<void> {
    const file = this.getFile(path, 'replace_content');

    if (!file) return;

    await this.transformFile(file, (noteContent) => {
      const newContent = noteContent.split(search).join(replacement);

      return newContent !== noteContent ? newContent : null;
    });
  }

  private locateLine(content: string, lineNumber: number, action: string): { range: Range; line: string } | null {
    const lineIndex = lineNumber - 1;

    if (lineIndex < 0 || lineIndex >= content.split('\n').length) {
      this.reportIssue(action, `invalid line number ${lineNumber}`);

      return null;
    }

    const range = ContentLocationService.getLineOffsets(content, lineIndex);

    return { range, line: content.slice(range.start, range.end) };
  }

  private async rewriteLine(path: string, lineNumber: number, action: string, rewrite: (line: string) => string | null): Promise<void> {
    const file = this.getFile(path, action);

    if (!file) return;

    await this.transformFile(file, (content) => {
      const located = this.locateLine(content, lineNumber, action);

      if (!located) return null;

      const next = rewrite(located.line);

      if (next === null || next === located.line) return null;

      return content.slice(0, located.range.start) + next + content.slice(located.range.end);
    });
  }

  private async deleteEntityLine(path: string, lineNumber: number, action: string, isEntity: (line: string) => boolean, entityName: string): Promise<void> {
    const file = this.getFile(path, action);

    if (!file) return;

    await this.transformFile(file, (content) => {
      const located = this.locateLine(content, lineNumber, action);

      if (!located) return null;

      if (!isEntity(located.line)) {
        this.reportIssue(action, `line ${lineNumber} is not a ${entityName}`, located.line);

        return null;
      }

      const range = ContentLocationService.expandRangeToIncludeNewline(content, located.range);

      return content.slice(0, range.start) + content.slice(range.end);
    });
  }

  private async insertLineAfter(path: string, action: string, afterLine: number, text: string): Promise<void> {
    const file = this.getFile(path, action);

    if (!file) return;

    await this.transformFile(file, (content) => {
      const point = ContentLocationService.findInsertionPointAtLine(content, Math.max(0, afterLine) + 1);
      const prefix = point.needsNewlineBefore ? '\n' : '';
      const suffix = point.needsNewlineAfter ? '\n' : '';

      return content.slice(0, point.offset) + prefix + text + suffix + content.slice(point.offset);
    });
  }

  private async updateTask({ path, lineNumber, status, taskText }: UpdateTaskParams): Promise<void> {
    await this.rewriteTask(path, lineNumber, 'update_task', status, (parsed, checkbox) => {
      const text = taskText === null ? parsed.text : TaskEditPlanner.replaceTaskText(parsed.text, taskText, checkbox);

      return `${parsed.prefix}${checkbox}]${parsed.spacing || ' '}${text}`;
    });
  }

  private async setTaskStatus({ path, lineNumber, status }: CompleteTaskParams): Promise<void> {
    await this.rewriteTask(path, lineNumber, 'complete_task', status, (parsed, checkbox) => `${parsed.prefix}${checkbox}]${parsed.spacing}${parsed.text}`);
  }

  private async rewriteTask(path: string, lineNumber: number, action: string, status: string | null, render: (parsed: ParsedTaskLine, checkbox: string) => string): Promise<void> {
    await this.rewriteLine(path, lineNumber, action, (line) => {
      const parsed = parseTaskLine(line);

      if (!parsed) {
        this.reportIssue(action, `line ${lineNumber} is not a task`, line);

        return null;
      }

      const checkbox = status === null ? parsed.checkbox : ContentLocationService.statusToCheckbox(status);

      if (checkbox === null) {
        this.reportIssue(action, `unknown task status "${status}"`);

        return null;
      }

      return render(parsed, checkbox);
    });
  }

  private async addTask({ path, text, afterLine }: AddTaskParams): Promise<void> {
    await this.insertLineAfter(path, 'add_task', afterLine, `- [${TODO_CHECKBOX}] ${text}`);
  }

  private async deleteTask({ path, lineNumber }: DeleteTaskParams): Promise<void> {
    await this.deleteEntityLine(path, lineNumber, 'delete_task', ContentLocationService.looksLikeTask, 'task');
  }

  private async updateHeading({ path, lineNumber, level, headingText }: UpdateHeadingParams): Promise<void> {
    await this.rewriteLine(path, lineNumber, 'update_heading', (line) => {
      const match = ContentLocationService.looksLikeHeading(line) ? line.match(HEADING_CAPTURE) : null;

      if (!match) {
        this.reportIssue('update_heading', `line ${lineNumber} is not a heading`, line);

        return null;
      }

      return this.headingPlanner.emitHeadingLine({
        path,
        level: level ?? match[1].length,
        heading_text: headingText ?? match[2],
      }, line);
    });
  }

  private async addHeading({ path, level, text, afterLine }: AddHeadingParams): Promise<void> {
    const line = this.headingPlanner.emitHeadingLine({ path, level, heading_text: text });

    await this.insertLineAfter(path, 'add_heading', afterLine, line);
  }

  private async deleteHeading({ path, lineNumber }: DeleteHeadingParams): Promise<void> {
    await this.deleteEntityLine(path, lineNumber, 'delete_heading', ContentLocationService.looksLikeHeading, 'heading');
  }

  private listItemRow(path: string, content: string): ListItemRow {
    return { id: 0, path, list_index: 0, item_index: 0, content, list_type: 'bullet', indent_level: 0 };
  }

  private async updateListItem({ path, lineNumber, itemText }: UpdateListItemParams): Promise<void> {
    await this.rewriteLine(path, lineNumber, 'update_list_item', (line) => {
      if (!ContentLocationService.looksLikeListItem(line)) {
        this.reportIssue('update_list_item', `line ${lineNumber} is not a list item`, line);

        return null;
      }

      return this.listItemPlanner.emitListItemLine(this.listItemRow(path, itemText), line);
    });
  }

  private async addListItem({ path, text, afterLine }: AddListItemParams): Promise<void> {
    await this.insertLineAfter(path, 'add_list_item', afterLine, this.listItemPlanner.emitListItemLine(this.listItemRow(path, text)));
  }

  private async deleteListItem({ path, lineNumber }: DeleteListItemParams): Promise<void> {
    await this.deleteEntityLine(path, lineNumber, 'delete_list_item', ContentLocationService.looksLikeListItem, 'list item');
  }

  private async transformMarkdownTable(path: string, tableIndex: number, action: string, buildRows: (header: string[], rows: string[][]) => string[][] | null): Promise<void> {
    const file = this.getFile(path, action);

    if (!file) return;

    await this.transformFile(file, (content) => {
      const range = MarkdownTableUtils.findTableByIndex(content, tableIndex, this.app.metadataCache.getFileCache(file)?.sections);

      if (!range) {
        this.reportIssue(action, `table ${tableIndex} not found in ${path}`);

        return null;
      }

      const parsed = MarkdownTableUtils.parseMarkdownTable(content.slice(range.start, range.end));

      if (!parsed) {
        this.reportIssue(action, `could not parse table ${tableIndex} in ${path}`);

        return null;
      }

      const nextRows = buildRows(parsed.header, parsed.rows);

      if (nextRows === null) return null;

      const records = nextRows.map(cells => Object.fromEntries(parsed.header.map((column, index) => [column, cells[index] ?? ''])));
      const rebuilt = this.tablePlanner.buildMarkdownTable(parsed.header, records);

      return content.slice(0, range.start) + rebuilt + '\n' + content.slice(range.end);
    });
  }

  private async addTableRow({ path, tableIndex, values }: AddTableRowParams): Promise<void> {
    await this.transformMarkdownTable(path, tableIndex, 'add_table_row', (header, rows) => [...rows, header.map(column => values[column] || '')]);
  }

  private async updateTableRow({ path, tableIndex, rowIndex, values }: UpdateTableRowParams): Promise<void> {
    await this.transformMarkdownTable(path, tableIndex, 'update_table_row', (header, rows) => {
      if (rowIndex < 0 || rowIndex >= rows.length) {
        this.reportIssue('update_table_row', `invalid row index ${rowIndex}`);

        return null;
      }

      return rows.map((row, index) => index === rowIndex ? header.map(column => values[column] ?? '') : row);
    });
  }

  private async setTableCell({ path, tableIndex, rowIndex, columnName, value }: SetTableCellParams): Promise<void> {
    await this.transformMarkdownTable(path, tableIndex, 'set_table_cell', (header, rows) => {
      const columnIndex = header.indexOf(columnName);

      if (columnIndex === -1) {
        this.reportIssue('set_table_cell', `column "${columnName}" not found`);

        return null;
      }

      if (rowIndex < 0 || rowIndex >= rows.length) {
        this.reportIssue('set_table_cell', `invalid row index ${rowIndex}`);

        return null;
      }

      const next = rows.map(row => [...row]);

      next[rowIndex][columnIndex] = value;

      return next;
    });
  }

  private async deleteTableRow({ path, tableIndex, rowIndex }: DeleteTableRowParams): Promise<void> {
    await this.transformMarkdownTable(path, tableIndex, 'delete_table_row', (_header, rows) => {
      if (rowIndex < 0 || rowIndex >= rows.length) {
        this.reportIssue('delete_table_row', `invalid row index ${rowIndex}`);

        return null;
      }

      return rows.filter((_, index) => index !== rowIndex);
    });
  }

  private async createNote({ path, content }: CreateNoteParams): Promise<void> {
    this.deps.assertAccess();
    const existing = this.app.vault.getAbstractFileByPath(normalizePath(path));

    if (existing) {
      logger.warn('Trigger: file already exists for createNote', path);

      return;
    }

    await createFileWithFolders(this.app.vault, path, content);
  }
}
