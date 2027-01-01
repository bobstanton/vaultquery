import type { Database } from 'sql.js';
import { textValue } from '../Database/QueryValues';
import { logger as rootLogger } from '../utils/logger';
import { formatUnknownValue } from '../utils/ResultFormatUtils';
import { createTableKey } from '../utils/StringUtils';
import type { PendingAction } from './PendingAction';
import type { IndexNoteData } from '../types';
import { isRecord } from '../utils/TypeGuards';
export type * from './PendingAction';
export { TRIGGER_FUNCTION_NAMES } from '../Constants/TriggerFunctionNames';
interface DeferTimer {
  id: number;
  win: Window;
}

type TriggerArgumentType = 'string' | 'number';

interface TriggerArgumentSpec {
  name: string;
  type: TriggerArgumentType;
}

type TriggerArgumentValues<S extends readonly TriggerArgumentSpec[]> = { [P in S[number] as P['name']]: P['type'] extends 'string' ? string : number };

function hasArguments<const S extends readonly TriggerArgumentSpec[]>(values: Record<string, string | number>, specs: S): values is Record<string, string | number> & TriggerArgumentValues<S> {
  return specs.every(spec => typeof values[spec.name] === spec.type);
}

declare const activeWindow: Window;

const logger = rootLogger.scope('Triggers');

export function assertNever(value: never): never {
  throw new Error(`Unhandled trigger action: ${JSON.stringify(value)}`);
}

interface QueueOptions {
  duringProcessing?: 'block' | 'allow';
  duringPreview?: 'block' | 'allow';
  deferWindow?: 'honor' | 'bypass';
}

export class TriggerFunctions {
  public indexingNote?: { data: IndexNoteData; realtime: boolean };
  private pendingActions: PendingAction[] = [];
  private isProcessingTriggers = false;
  private isPreviewMode = false;
  private readOnlyDepth = 0;
  private readonly debounceExpiry = new Map<string, number>();
  private nextDebounceSweep = 0;

  private deferredActionsByKey: Map<string, PendingAction[]> = new Map();
  private deferTimers: Map<string, DeferTimer> = new Map();
  private currentDeferKey: string | null = null;
  private onDeferredReady: (() => void) | null = null;

  // Track direct apply targets to distinguish them from cascades.
  // During applyDML, only block sync for DIRECT targets; allow cascades to queue.
  private directApplyTargets: Set<string> | null = null;
  private directNotePaths?: ReadonlySet<string>;

  private static readonly AUTO_SYNC_QUEUE_OPTIONS: QueueOptions = { duringPreview: 'allow', deferWindow: 'bypass' };

  public withReadOnlyExecution<T>(read: () => T): T {
    this.readOnlyDepth++;

    try {
      return read();
    }
    finally {
      this.readOnlyDepth--;
    }
  }

  private assertActionsAllowed(): void {
    if (this.readOnlyDepth > 0) {
      throw new Error('Read-only queries cannot invoke trigger actions.');
    }
  }

  private guarded(fn: () => PendingAction | null, allowInPreview = false): 0 | 1 {
    const options: QueueOptions = allowInPreview ? { duringPreview: 'allow' } : {};
    const action = fn();

    if (action === null) return 0;

    return this.queueAction(action, options) ? 1 : 0;
  }

  private actionFromArgs<const S extends readonly TriggerArgumentSpec[]>(functionName: string, args: unknown[], specs: S, build: (values: TriggerArgumentValues<S>) => PendingAction | null): PendingAction | null {
    const values: Record<string, string | number> = {};
    const invalidValues: Record<string, unknown> = {};

    for (let index = 0; index < specs.length; index++) {
      const spec = specs[index];
      const value = args[index];

      if ((typeof value === 'string' || typeof value === 'number') && typeof value === spec.type) values[spec.name] = value;
      else invalidValues[spec.name] = value;
    }

    if (Object.keys(invalidValues).length > 0) {
      logger.warn(`${functionName}: invalid arguments`, invalidValues);

      return null;
    }

    if (!hasArguments(values, specs)) return null;

    return build(values);
  }

  private canQueue(options: QueueOptions = {}): boolean {
    this.assertActionsAllowed();
    if ((options.duringProcessing ?? 'block') === 'block' && this.isProcessingTriggers) return false;
    if ((options.duringPreview ?? 'block') === 'block' && this.isPreviewMode) return false;

    return true;
  }

  private queueAction(action: PendingAction, options: QueueOptions = {}): boolean {
    if (!this.canQueue(options)) return false;

    if ((options.deferWindow ?? 'honor') === 'honor' && this.currentDeferKey) {
      const existing = this.deferredActionsByKey.get(this.currentDeferKey) || [];

      existing.push(action);
      this.deferredActionsByKey.set(this.currentDeferKey, existing);
    } else {
      this.pendingActions.push(action);
    }

    return true;
  }

  /**
   * Register all vq_* functions with the SQLite database.
   */
  public register(db: Database): void {
    db.create_function('vq_set_property', (path: unknown, key: unknown, value: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_set_property', [path, key], [{ name: 'path', type: 'string' }, { name: 'key', type: 'string' }], values => ({
        type: 'set_property',
        params: { path: values.path, key: values.key, value: formatUnknownValue(value) }
      })))
    );

    db.create_function('vq_remove_property', (path: unknown, key: unknown) => this.guarded(() => this.actionFromArgs('vq_remove_property', [path, key], [{ name: 'path', type: 'string' }, { name: 'key', type: 'string' }], values => ({
        type: 'remove_property',
        params: { path: values.path, key: values.key }
      })))
    );

    // Allow during preview mode since notifications don't modify files.
    // Still block during isProcessingTriggers to prevent cascade spam.
    db.create_function('vq_notify', (message: unknown) => this.guarded(() => ({
        type: 'notify',
        params: { message: formatUnknownValue(message) }
      }), true)
    );

    db.create_function('vq_log', (message: unknown) => {
      this.assertActionsAllowed();
      logger.debug('vq_log', message);

      return 1;
    });

    db.create_function('vq_rename_note', (path: unknown, newName: unknown) => this.guarded(() => this.actionFromArgs('vq_rename_note', [path, newName], [{ name: 'path', type: 'string' }, { name: 'newName', type: 'string' }], values => ({
        type: 'rename_note',
        params: { path: values.path, newName: values.newName }
      })))
    );

    db.create_function('vq_set_content', (path: unknown, content: unknown) => this.guarded(() => this.actionFromArgs('vq_set_content', [path], [{ name: 'path', type: 'string' }], values => ({
        type: 'set_content',
        params: { path: values.path, content: formatUnknownValue(content) }
      })))
    );

    db.create_function('vq_replace_content', (path: unknown, search: unknown, replacement: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_replace_content', [path, search], [{ name: 'path', type: 'string' }, { name: 'search', type: 'string' }], values => ({
        type: 'replace_content',
        params: { path: values.path, search: values.search, replacement: formatUnknownValue(replacement) }
      })))
    );

    // Use after direct SQL changes to notes.content:
    //   UPDATE notes SET content = replace(content, '{{today}}', date('now')) WHERE path = NEW.path;
    //   SELECT vq_sync_content(NEW.path);
    db.create_function('vq_sync_content', (path: unknown) => {
      if (!this.canQueue()) return 0;

      if (typeof path !== 'string') {
        logger.warn('vq_sync_content: invalid arguments', { path });

        return 0;
      }

      const result = db.exec('SELECT content FROM notes WHERE path = ?', [path]);

      if (result.length === 0) {
        logger.warn('vq_sync_content: note not found', { path });

        return 0;
      }

      const content = textValue(result[0].values[0][0]);

      return this.queueAction({ type: 'set_content', params: { path, content } }) ? 1 : 0;
    });

    // Use in WHEN clause to debounce trigger execution:
    //   WHEN vq_debounce('my_trigger', 500)
    // Or per-path debouncing:
    //   WHEN vq_debounce('my_trigger:' || NEW.path, 500)
    db.create_function('vq_debounce', (key: unknown, ms: unknown) => {
      this.assertActionsAllowed();

      if (typeof key !== 'string' || typeof ms !== 'number') {
        logger.warn('vq_debounce: invalid arguments', { key, ms });

        return 0;
      }

      const now = Date.now();

      if (now < (this.debounceExpiry.get(key) ?? 0)) return 0;

      if (this.debounceExpiry.size >= 1000 && now >= this.nextDebounceSweep) {
        for (const [name, expiry] of this.debounceExpiry) {
          if (expiry <= now) this.debounceExpiry.delete(name);
        }

        this.nextDebounceSweep = now + 60_000;
      }

      this.debounceExpiry.set(key, now + ms);

      return 1;
    });

    // Use at the START of trigger body to defer all subsequent vq_* calls:
    //   BEGIN
    //     SELECT vq_defer('my_trigger:' || NEW.path, 3000);
    //     SELECT vq_set_property(...);  -- This will be deferred
    //   END
    // If the trigger fires again within ms, the timer resets and previous actions are discarded.
    db.create_function('vq_defer', (key: unknown, ms: unknown) => {
      this.assertActionsAllowed();

      if (typeof key !== 'string' || typeof ms !== 'number') {
        logger.warn('vq_defer: invalid arguments', { key, ms });

        return 0;
      }

      if (this.isPreviewMode && !this.directApplyTargets) return 1;

      const existingTimer = this.deferTimers.get(key);

      if (existingTimer) {
        existingTimer.win.clearTimeout(existingTimer.id);
      }

      this.deferredActionsByKey.delete(key);
      this.currentDeferKey = key;

      const timerWindow = activeWindow;

      const timer = timerWindow.setTimeout(() => {
        this.deferTimers.delete(key);

        const deferred = this.deferredActionsByKey.get(key);

        if (deferred && deferred.length > 0) {
          for (const action of deferred) this.pendingActions.push(action);
          this.deferredActionsByKey.delete(key);

          if (this.onDeferredReady) {
            this.onDeferredReady();
          }
        }
      }, ms);

      this.deferTimers.set(key, { id: timer, win: timerWindow });

      return 1;
    });

    db.create_function('vq_move_completed_tasks', (path: unknown, lineNumber: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_move_completed_tasks', [path, lineNumber], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }], values => ({
        type: 'move_completed_tasks',
        params: { path: values.path, lineNumber: values.lineNumber }
      })))
    );

    db.create_function('vq_complete_task', (path: unknown, lineNumber: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_complete_task', [path, lineNumber], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }], values => ({
        type: 'complete_task',
        params: { path: values.path, lineNumber: values.lineNumber, status: 'DONE' }
      })))
    );

    db.create_function('vq_uncomplete_task', (path: unknown, lineNumber: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_uncomplete_task', [path, lineNumber], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }], values => ({
        type: 'complete_task',
        params: { path: values.path, lineNumber: values.lineNumber, status: 'TODO' }
      })))
    );

    db.create_function('vq_set_task_status', (path: unknown, lineNumber: unknown, status: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_set_task_status', [path, lineNumber, status], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }, { name: 'status', type: 'string' }], values => ({
        type: 'complete_task',
        params: { path: values.path, lineNumber: values.lineNumber, status: values.status }
      })))
    );

    db.create_function('vq_set_task_text', (path: unknown, lineNumber: unknown, text: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_set_task_text', [path, lineNumber], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }], values => ({
        type: 'update_task',
        params: { path: values.path, lineNumber: values.lineNumber, status: null, taskText: formatUnknownValue(text) }
      })))
    );

    db.create_function('vq_add_task', (path: unknown, text: unknown, afterLine: unknown) => this.guarded(() => this.actionFromArgs('vq_add_task', [path], [{ name: 'path', type: 'string' }], values => ({
        type: 'add_task',
        params: { path: values.path, text: formatUnknownValue(text), afterLine: typeof afterLine === 'number' ? afterLine : 0 }
      })))
    );

    db.create_function('vq_delete_task', (path: unknown, lineNumber: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_delete_task', [path, lineNumber], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }], values => ({
        type: 'delete_task',
        params: { path: values.path, lineNumber: values.lineNumber }
      })))
    );

    db.create_function('vq_set_heading_text', (path: unknown, lineNumber: unknown, text: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_set_heading_text', [path, lineNumber], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }], values => ({
        type: 'update_heading',
        params: { path: values.path, lineNumber: values.lineNumber, level: null, headingText: formatUnknownValue(text) }
      })))
    );

    db.create_function('vq_set_heading_level', (path: unknown, lineNumber: unknown, level: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_set_heading_level', [path, lineNumber, level], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }, { name: 'level', type: 'number' }], values => ({
        type: 'update_heading',
        params: { path: values.path, lineNumber: values.lineNumber, level: values.level, headingText: null }
      })))
    );

    db.create_function('vq_add_heading', (path: unknown, level: unknown, text: unknown, afterLine: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_add_heading', [path, level], [{ name: 'path', type: 'string' }, { name: 'level', type: 'number' }], values => ({
        type: 'add_heading',
        params: {
          path: values.path,
          level: values.level,
          text: formatUnknownValue(text),
          afterLine: typeof afterLine === 'number' ? afterLine : 0
        }
      })))
    );

    db.create_function('vq_delete_heading', (path: unknown, lineNumber: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_delete_heading', [path, lineNumber], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }], values => ({
        type: 'delete_heading',
        params: { path: values.path, lineNumber: values.lineNumber }
      })))
    );

    db.create_function('vq_set_list_item_text', (path: unknown, lineNumber: unknown, text: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_set_list_item_text', [path, lineNumber], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }], values => ({
        type: 'update_list_item',
        params: { path: values.path, lineNumber: values.lineNumber, itemText: formatUnknownValue(text) }
      })))
    );

    db.create_function('vq_add_list_item', (path: unknown, text: unknown, afterLine: unknown) => this.guarded(() => this.actionFromArgs('vq_add_list_item', [path], [{ name: 'path', type: 'string' }], values => ({
        type: 'add_list_item',
        params: { path: values.path, text: formatUnknownValue(text), afterLine: typeof afterLine === 'number' ? afterLine : 0 }
      })))
    );

    db.create_function('vq_delete_list_item', (path: unknown, lineNumber: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_delete_list_item', [path, lineNumber], [{ name: 'path', type: 'string' }, { name: 'lineNumber', type: 'number' }], values => ({
        type: 'delete_list_item',
        params: { path: values.path, lineNumber: values.lineNumber }
      })))
    );

    db.create_function('vq_add_table_row', (path: unknown, tableIndex: unknown, valuesJson: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_add_table_row', [path, tableIndex, valuesJson], [{ name: 'path', type: 'string' }, { name: 'tableIndex', type: 'number' }, { name: 'valuesJson', type: 'string' }], values => {
        const parsedValues = parseTableValues(values.valuesJson);

        if (!parsedValues) {
          logger.warn('vq_add_table_row: JSON must be an object', { valuesJson });

          return null;
        }

        return { type: 'add_table_row', params: { path: values.path, tableIndex: values.tableIndex, values: parsedValues } };
      }))
    );

    db.create_function('vq_set_table_cell', (path: unknown, tableIndex: unknown, rowIndex: unknown, columnName: unknown, value: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_set_table_cell', [path, tableIndex, rowIndex, columnName], [{ name: 'path', type: 'string' }, { name: 'tableIndex', type: 'number' }, { name: 'rowIndex', type: 'number' }, { name: 'columnName', type: 'string' }], values => ({
        type: 'set_table_cell',
        params: { path: values.path, tableIndex: values.tableIndex, rowIndex: values.rowIndex, columnName: values.columnName, value: formatUnknownValue(value) }
      })))
    );

    db.create_function('vq_delete_table_row', (path: unknown, tableIndex: unknown, rowIndex: unknown) =>
      this.guarded(() => this.actionFromArgs('vq_delete_table_row', [path, tableIndex, rowIndex], [{ name: 'path', type: 'string' }, { name: 'tableIndex', type: 'number' }, { name: 'rowIndex', type: 'number' }], values => ({
        type: 'delete_table_row',
        params: { path: values.path, tableIndex: values.tableIndex, rowIndex: values.rowIndex }
      })))
    );

    // If the note already exists, this does nothing (use vq_set_content to overwrite)
    db.create_function('vq_create_note', (path: unknown, content: unknown) => this.guarded(() => this.actionFromArgs('vq_create_note', [path], [{ name: 'path', type: 'string' }], values => ({
        type: 'create_note',
        params: { path: values.path, content: formatUnknownValue(content) }
      })))
    );

    this.registerSyncHandlers(db);
  }

  private registerSyncHandlers(db: Database): void {
    const handlers = new Map<string, (path: unknown, key: unknown, first: unknown, second: unknown) => number>();

    db.create_function('_vq_sync', (type: string, path: unknown, key: unknown, first: unknown, second: unknown) =>
      handlers.get(type)?.(path, key, first, second) ?? 0);

    const onIndexUpdate = (type: string, action: (path: string, line: number | string, first: unknown, second: unknown, incoming?: IndexNoteData) => PendingAction | null) => {
      handlers.set(type, (path, line, first, second) => {
        if (typeof path !== 'string' || (typeof line !== 'number' && typeof line !== 'string')) return 0;
        if (!this.indexingNote?.realtime && (!this.directNotePaths || this.directNotePaths.has(path))) return 0;
        const incoming = this.indexingNote?.data;
        const pending = action(path, line, first, second, path === incoming?.note.path ? incoming : undefined);

        return pending && this.queueAction(pending, TriggerFunctions.AUTO_SYNC_QUEUE_OPTIONS) ? 1 : 0;
      });
    };

    onIndexUpdate('update_task', (path, lineNumber, status, taskText, incoming) => {
      if (typeof lineNumber !== 'number') return null;
      const file = incoming?.tasks?.find(row => row.line_number === lineNumber);
      const nextStatus = typeof status === 'string' && status !== file?.status ? status : null;
      const nextText = typeof taskText === 'string' && taskText !== file?.task_text ? taskText : null;

      return nextStatus === null && nextText === null ? null : { type: 'update_task', params: { path, lineNumber, status: nextStatus, taskText: nextText } };
    });
    onIndexUpdate('update_heading', (path, lineNumber, level, headingText, incoming) => {
      if (typeof lineNumber !== 'number') return null;
      const file = incoming?.headings?.find(row => row.line_number === lineNumber);
      const nextLevel = typeof level === 'number' && level !== file?.level ? level : null;
      const nextText = typeof headingText === 'string' && headingText !== file?.heading_text ? headingText : null;

      return nextLevel === null && nextText === null ? null : { type: 'update_heading', params: { path, lineNumber, level: nextLevel, headingText: nextText } };
    });
    onIndexUpdate('update_list_item', (path, lineNumber, itemText, _unused, incoming) => {
      if (typeof lineNumber !== 'number' || typeof itemText !== 'string' || incoming?.listItems?.some(row => row.line_number === lineNumber && row.content === itemText)) return null;

      return { type: 'update_list_item', params: { path, lineNumber, itemText } };
    });
    onIndexUpdate('set_property', (path, key, value, _unused, incoming) => {
      if (typeof key !== 'string' || typeof value !== 'string' || incoming?.frontmatterData?.some(row => row.key === key && row.value === value)) return null;

      return { type: 'set_property', params: { path, key, value } };
    });

    const onTableChange = (name: string, action: (path: string, tableIndex: number, arg3: unknown, arg4: unknown) => PendingAction | null) => {
      handlers.set(name, (path, tableIndex, arg3, arg4) => {
        if (typeof path !== 'string' || typeof tableIndex !== 'number') return 0;
        if (this.isPreviewMode && (!this.directApplyTargets || this.isDirectApplyTarget(path, tableIndex))) return 0;
        const pending = action(path, tableIndex, arg3, arg4);

        return pending && this.queueAction(pending, { duringProcessing: 'allow', duringPreview: 'allow' }) ? 1 : 0;
      });
    };

    onTableChange('add_table_row', (path, tableIndex, json, position) => {
      const values = parseTableValues(json);
      const rowIndex = typeof position === 'number' ? position : undefined;

      return values && { type: 'add_table_row', params: { path, tableIndex, rowIndex, values } };
    });

    onTableChange('update_table_row', (path, tableIndex, rowIndex, json) => {
      const values = parseTableValues(json);

      return values && typeof rowIndex === 'number' ? { type: 'update_table_row', params: { path, tableIndex, rowIndex, values } } : null;
    });

    onTableChange('set_table_cell', (path, tableIndex, rowIndex, json) => {
      const values = parseTableValues(json);

      if (!values || typeof rowIndex !== 'number') return null;
      const [columnName] = Object.keys(values);
      const value = values[columnName];

      if (this.indexingNote?.data.note.path === path && this.indexingNote.data.tableCells?.some(cell =>
        cell.tableIndex === tableIndex && cell.rowIndex === rowIndex && cell.columnName === columnName && cell.cellValue === value)) return null;

      return { type: 'set_table_cell', params: { path, tableIndex, rowIndex, columnName, value } };
    });

    onTableChange('delete_table_row', (path, tableIndex, rowIndex) =>
      typeof rowIndex === 'number' ? { type: 'delete_table_row', params: { path, tableIndex, rowIndex } } : null);
  }

  private getActionPriority(action: PendingAction): number {
    switch (action.type) {
      case 'update_task':
      case 'complete_task':
      case 'add_task':
      case 'delete_task':
      case 'update_heading':
      case 'add_heading':
      case 'delete_heading':
      case 'update_list_item':
      case 'add_list_item':
      case 'delete_list_item':
      case 'set_table_cell':
      case 'add_table_row':
      case 'update_table_row':
      case 'delete_table_row':
        return 1;

      case 'move_completed_tasks':
      case 'set_property':
      case 'remove_property':
        return 2;

      case 'set_content':
      case 'replace_content':
        return 3;

      case 'notify':
      case 'rename_note':
      case 'create_note':
        return 4;

      default:
        return assertNever(action);
    }
  }

  /** Line number (or insertion line) an action targets, for ordering. */
  private getActionLine(action: PendingAction): number | null {
    if ('lineNumber' in action.params) {
      return action.params.lineNumber;
    }

    if ('afterLine' in action.params) {
      return action.params.afterLine;
    }

    return null;
  }

  /** Row index for table actions, for ordering within one table. */
  private getActionTablePosition(action: PendingAction): { tableIndex: number; rowIndex: number } | null {
    if (action.type === 'set_table_cell' || action.type === 'update_table_row' || action.type === 'delete_table_row') {
      return { tableIndex: action.params.tableIndex, rowIndex: action.params.rowIndex };
    }

    return null;
  }

  public getPendingActions(): PendingAction[] {
    const actions = [...this.pendingActions];

    this.pendingActions = [];

    const pathsWithLineActions = new Set<string>();

    for (const action of actions) {
      if (this.getActionPriority(action) === 1 && 'path' in action.params) {
        pathsWithLineActions.add(action.params.path);
      }
    }

    const filteredActions = actions.filter(action => {
      if (action.type === 'set_content' || action.type === 'replace_content') {
        const { path } = action.params;

        if (pathsWithLineActions.has(path)) {
          return false;
        }
      }

      return true;
    });

    // Within one pass each action re-reads the file but targets line numbers
    // captured before earlier actions shifted them. Processing positions in
    // descending order keeps every remaining target valid. The sort is stable,
    // so actions without a comparable position keep their queue order.
    filteredActions.sort((a, b) => {
      const priorityDelta = this.getActionPriority(a) - this.getActionPriority(b);

      if (priorityDelta !== 0) {
        return priorityDelta;
      }

      if (this.getActionPriority(a) !== 1 || !('path' in a.params) || !('path' in b.params) || a.params.path !== b.params.path) {
        return 0;
      }

      const tableA = this.getActionTablePosition(a);
      const tableB = this.getActionTablePosition(b);

      if (tableA && tableB && tableA.tableIndex === tableB.tableIndex) {
        return tableB.rowIndex - tableA.rowIndex;
      }

      if (tableA || tableB) {
        return 0;
      }

      const lineA = this.getActionLine(a);
      const lineB = this.getActionLine(b);

      if (lineA !== null && lineB !== null) {
        return lineB - lineA;
      }

      return 0;
    });

    return filteredActions;
  }

  public hasPendingActions(): boolean {
    return this.pendingActions.length > 0;
  }

  public getPendingActionsCount(): number {
    return this.pendingActions.length;
  }

  public limitPendingActions(maxCount: number): void {
    if (this.pendingActions.length > maxCount) {
      this.pendingActions = this.pendingActions.slice(0, maxCount);
    }
  }

  public setProcessingTriggers(value: boolean): void {
    this.isProcessingTriggers = value;
  }

  public getIsProcessingTriggers(): boolean {
    return this.isProcessingTriggers;
  }

  public setPreviewMode(value: boolean): void {
    this.isPreviewMode = value;
  }

  public setDirectApplyTargets(targets: Array<{ path: string; tableIndex: number }> | null, notePaths?: readonly string[]): void {
    this.directNotePaths = notePaths && new Set(notePaths);
    this.directApplyTargets = targets
      ? new Set(targets.map(target => createTableKey(target.path, target.tableIndex)))
      : null;
  }

  public isDirectApplyTarget(path: string, tableIndex: number): boolean {
    return this.directApplyTargets?.has(createTableKey(path, tableIndex)) ?? false;
  }

  public clearPendingActions(): void {
    this.pendingActions = [];
  }

  public queueSetProperty(path: string, key: string, value: string): void {
    this.queueAction({
      type: 'set_property',
      params: { path, key, value }
    }, TriggerFunctions.AUTO_SYNC_QUEUE_OPTIONS);
  }

  public getPendingPropertyKeys(path: string): Set<string> {
    const keys = new Set<string>();

    for (const action of this.pendingActions) {
      if (action.type === 'set_property' && action.params.path === path) {
        keys.add(action.params.key);
      }
    }

    return keys;
  }

  public setOnDeferredReady(callback: () => void): void {
    this.onDeferredReady = callback;
  }

  public clearCurrentDeferKey(): void {
    this.currentDeferKey = null;
  }

  public clearDeferTimers(): void {
    for (const timer of this.deferTimers.values()) {
      timer.win.clearTimeout(timer.id);
    }

    this.deferTimers.clear();
    this.deferredActionsByKey.clear();
  }
}

function parseTableValues(json: unknown): Record<string, string> | null {
  if (typeof json !== 'string') return null;

  try {
    const parsed: unknown = JSON.parse(json);

    return isRecord(parsed)
      ? Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, formatUnknownValue(value)]))
      : null;
  } catch {
    return null;
  }
}
