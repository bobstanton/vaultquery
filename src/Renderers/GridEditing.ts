import type { GridInsert } from './GridInsert';
import { type App, Menu, Scope } from 'obsidian';
import { cellEditor, fieldDisplay, fieldPresentation } from './FieldControl';
import { checkboxText, isChecked } from './GridFields';
import type { FieldEditor } from '../WriteSync/EditableFields';
import { BaseRenderer } from './BaseRenderer';
import { editorText, gridRowModal, multilineField, openRowDialog } from '../Modals/GridRowModal';
import { createWriteButtons } from './WriteButtons';
import { LongTextEditor, SlickEditorLock, TextEditor } from 'slickgrid';
import type { Column, GridOption, SlickGrid } from 'slickgrid';
import { formatUnknownValue } from '../utils/ResultFormatUtils';
import { FileWriteApplyError } from '../WriteSync/FileWriteTypes';
import { getErrorMessage } from '../utils/ErrorMessages';

export type EditRow = Record<string, unknown>;
type EditableGrid = SlickGrid<EditRow, Column, GridOption>;

export interface GridChange {
  row: EditRow;
  field: string;
  before: unknown;
  value: string;
}

export interface RowFields {
  fields: string[];
  editor?: (row: EditRow, field: string) => FieldEditor;
  storage?: (row: EditRow, field: string) => FieldEditor | undefined;
  suggestions?: (field: string, kind: FieldEditor, row: EditRow) => Promise<string[]>;
  required?: string[];
  columns?: string[];
  timestamps?: boolean;
  validate?: (row: EditRow, writable: string[]) => void;
  canEdit?: (row: EditRow, field: string) => boolean;
}

export interface GridEditing extends RowFields {
  mode: 'apply' | 'realtime';
  keys?: string[];
  insert?: () => Promise<GridInsert>;
  save: (changes: GridChange[]) => void | Promise<void | string[]>;
  direct?: boolean;
}

class MultilineEditor<T, C extends Column<T>, O extends GridOption<C>> extends LongTextEditor<T, C, O> {
  init(): void {
    this.wrapper = this.args.container.ownerDocument.body.createDiv({ cls: 'vaultquery-multiline' });
    this.input = this.wrapper.createEl('textarea', { attr: { 'aria-label': String(this.args.column.field) } });
    this.input.onkeydown = event => this.handleKeyDown(event);
    this.focus();
  }

  position(): void {
    const rect = this.args.container.getBoundingClientRect();
    const viewport = this.wrapper.ownerDocument.documentElement;
    const pane = this.args.container.closest('.view-content');
    const bottom = Math.min(viewport.clientHeight, pane?.getBoundingClientRect().bottom ?? viewport.clientHeight);

    this.wrapper.setCssProps({
      '--vq-editor-left': Math.max(0, Math.min(rect.left, viewport.clientWidth - this.wrapper.offsetWidth)) + 'px',
      '--vq-editor-top': Math.max(0, Math.min(rect.top, bottom - this.wrapper.offsetHeight)) + 'px',
    });
  }

  destroy(): void {
    this.input.onkeydown = null;
    this.wrapper.remove();
  }

  handleKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) return;

    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      this.save();

      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      this.cancel();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      if (event.shiftKey) this.args.grid.navigatePrev();
      else this.args.grid.navigateNext();
    } else if (this.args.grid.getOptions().editorCellNavOnLRKeys) {
      const cursor = this.input.selectionStart;

      if (event.key === 'ArrowLeft' && cursor === 0) this.args.grid.navigatePrev();
      if (event.key === 'ArrowRight' && cursor === this.input.value.length) this.args.grid.navigateNext();
    }
  }

  containsEvent(event: Event): boolean {
    return event.composedPath().includes(this.wrapper);
  }

  serializeValue(): string {
    return editorText(this.input.value, this.defaultValue);
  }

  isValueChanged(): boolean {
    return this.input.value !== (this.defaultValue ?? '').replace(/\r\n?/g, '\n');
  }
}

export class GridEditor {
  private grid?: EditableGrid;
  private closeRowEditor?: () => void;
  private readonly pending = new Map<EditRow, Map<string, GridChange>>();
  private readonly errors: HTMLElement;
  private readonly summary?: HTMLElement;
  private readonly apply?: HTMLButtonElement;
  private insert?: HTMLButtonElement;
  private readonly discard?: HTMLButtonElement;
  private deferred = false;
  private partial = false;
  private saving = false;
  private error = '';
  readonly fieldText: (row: EditRow, field: string) => string | undefined;

  constructor(private readonly app: App, public editing: GridEditing, parent: HTMLElement, columns: Column[], options: GridOption, private readonly refresh?: () => Promise<void>) {
    this.errors = parent.createDiv({ cls: 'vaultquery-edit-errors' });

    if (editing.mode === 'apply') {
      this.summary = parent.createDiv({ cls: 'vaultquery-preview-summary vaultquery-summary-update', attr: { role: 'status' } });
      const actions = createWriteButtons(parent);

      this.apply = actions.primary;
      this.discard = actions.cancel;

      this.apply.onclick = () => {
        if (this.commit()) void this.save();
      };
    } else if (!editing.direct) {
      this.discard = parent.createEl('button', { cls: 'vaultquery-cancel-btn', text: 'Discard and reload' });
    }

    if (this.discard) {
      this.discard.onclick = () => {
        this.grid?.getEditorLock().cancelCurrentEdit();

        for (const changes of this.pending.values()) {
          for (const change of changes.values()) change.row[change.field] = change.before;
        }

        this.pending.clear();
        this.error = '';
        this.partial = false;
        this.deferred = false;
        this.grid?.invalidate();
        this.update();
        void this.refresh?.();
      };
    }

    options.editable = true;
    options.autoEdit = false;
    options.enableCellNavigation = true;
    options.editorLock = new SlickEditorLock();

    options.editCommandHandler = (item: EditRow, column, command) => {
      const field = String(column.field);
      const before = item[field];

      command.execute();
      this.change([{ row: item, field, before, value: String(item[field]) }]);
    };

    const displayed = new Set<string>();
    const displayKind = (row: EditRow, field: string) => this.editing.canEdit?.(row, field) === false ? undefined : this.editing.editor?.(row, field);

    this.fieldText = (row, field) => displayed.has(field) ? fieldPresentation(parent, displayKind(row, field), row[field])?.text : undefined;

    for (const column of columns) {
      const field = String(column.field);

      if (!editing.fields.includes(field)) continue;
      const fallback = column.formatter ?? options.defaultFormatter;

      if (fallback && !column.asyncPostRender) {
        displayed.add(field);

        column.formatter = (index, cell, value, col, row: EditRow, grid) => {
          const display = fieldDisplay(parent, field, displayKind(row, field), value);

          return display ?? fallback(index, cell, value, col, row, grid);
        };
      }

      column.editor = TextEditor;
      column.cssClass = ((column.cssClass ?? '') + ' vaultquery-editable').trim();
    }

    this.update();
  }

  mount(grid: EditableGrid): void {
    this.grid = grid;
    this.updateInsertVisibility();
    const container = grid.getContainerNode();
    const doc = container.ownerDocument;
    let editingRow: Element | null = null;
    const scope = new Scope(this.app.scope);

    scope.register(['Mod'], 'Enter', event => {
      const editor = grid.getCellEditor();

      if (!(editor instanceof MultilineEditor) || !editor.containsEvent(event) || event.isComposing) return;
      editor.save();

      return false;
    });

    const commitOutside = (event: Event) => {
      const editor = grid.getCellEditor();
      const path = event.composedPath();

      if (!editor || path.includes(container)) return;
      if (this.apply && path.includes(this.apply) || this.discard && path.includes(this.discard)) return;
      if (editor instanceof MultilineEditor && editor.containsEvent(event)) return;
      grid.getEditorLock().commitCurrentEdit();
    };

    grid.onBeforeCellEditorDestroy.subscribe(() => {
      this.app.keymap.popScope(scope);
      editingRow?.classList.remove('vaultquery-editing-row');
      editingRow = null;
      if (this.apply) queueMicrotask(() => this.updateButtons());
      doc.removeEventListener('pointerdown', commitOutside, true);
      doc.removeEventListener('focusin', commitOutside, true);
      if (this.deferred) queueMicrotask(() => this.flushRefresh());
    });
    grid.onBeforeEditCell.subscribe((_event, { item, column }: { item: EditRow; column: Column }) => {
      const field = String(column.field);

      if (!this.canEdit(item, field)) return false;
      const kind = this.editing.editor?.(item, field) ?? 'text';

      if (kind === 'checkbox' && !column.asyncPostRender) return false;
      const node = grid.getActiveCellNode();
      const title = field === 'title' && this.editing.keys?.includes('path');
      const clipped = !title && node && node.scrollWidth > node.clientWidth;

      if (this.apply) queueMicrotask(() => this.updateButtons());
      editingRow = node?.closest('.slick-row') ?? null;
      editingRow?.classList.add('vaultquery-editing-row');
      const load = this.editing.suggestions;

      column.editor = kind === 'multiline' || kind === 'text' && (clipped || multilineField(field, item[field])) ? MultilineEditor
        : kind === 'text' && !load ? TextEditor : cellEditor(field, kind, item[field], load && ((name, type) => load(name, type, item)));
      this.app.keymap.pushScope(scope);
      doc.addEventListener('pointerdown', commitOutside, true);
      doc.addEventListener('focusin', commitOutside, true);

      return true;
    });

    const showMenu = (mouse: MouseEvent, open?: () => void) => {
      if (!open && !this.editing.insert) return;
      mouse.preventDefault();
      mouse.stopPropagation();
      const menu = new Menu();

      if (open) menu.addItem(item => item.setTitle('Edit row').setIcon('pencil').onClick(open));

      if (this.editing.insert) {
        menu.addItem(item => item.setTitle('Insert row').setIcon('plus').setDisabled(this.insertBlocked()).onClick(() => this.insertRow()));
      }

      menu.showAtMouseEvent(mouse);
    };

    grid.onContextMenu.subscribe((event, { row, cell }) => {
      const mouse = event.getNativeEvent<MouseEvent>();

      if (mouse) showMenu(mouse, row === undefined || cell === undefined ? undefined : this.rowAction(grid, row, cell));
    });
    grid.onHeaderContextMenu.subscribe(event => {
      const mouse = event.getNativeEvent<MouseEvent>();

      if (mouse) showMenu(mouse);
    });

    grid.onClick.subscribe((event, { row, cell }) => {
      if (!event.target?.classList.contains('vaultquery-grid-checkbox')) return;
      event.stopImmediatePropagation();
      this.toggleCheckbox(grid, row, cell);
    });

    grid.onKeyDown.subscribe((event, { row, cell }) => {
      if (event.key === ' ' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !grid.getCellEditor()
        && grid.getActiveCellNode()?.querySelector('.vaultquery-grid-checkbox')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.getNativeEvent<KeyboardEvent>()?.repeat) this.toggleCheckbox(grid, row, cell);

        return;
      }

      if (event.key === 'Insert' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && this.editing.insert && !grid.getCellEditor()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.insertRow();

        return;
      }

      if (event.key !== 'Enter' || event.altKey) return;

      if (event.shiftKey && !event.ctrlKey && !event.metaKey && !grid.getCellEditor()) {
        if (!grid.getColumns()[cell]?.editor) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const field = String(grid.getColumns()[cell].field);
        const kind = this.editing.editor?.(grid.getDataItem(row), field);

        if (!kind || kind === 'text' || kind === 'multiline') grid.editActiveCell(MultilineEditor);
        else grid.editActiveCell();

        return;
      }

      if (!(event.ctrlKey || event.metaKey) || event.shiftKey) return;
      const open = this.rowAction(grid, row, cell);

      if (!open) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      open();
    });
    grid.onBeforeDestroy.subscribe(() => {
      this.deferred = false;
      this.grid = undefined;
      this.closeRowEditor?.();
    });
  }

  updateInsertVisibility(): void {
    if (!this.grid || !this.editing.insert) return;

    if (this.grid.getDataLength()) {
      this.insert?.remove();
      this.insert = undefined;
    } else if (!this.insert) {
      this.insert = createEl('button', { cls: 'vaultquery-insert-row', text: 'Insert row' });
      this.insert.disabled = this.insertBlocked();
      this.insert.onclick = () => this.insertRow();
      this.errors.after(this.insert);
    }
  }

  private insertBlocked(): boolean {
    return this.saving || Boolean(this.pending.size) || Boolean(this.error) || Boolean(this.closeRowEditor);
  }

  private insertRow(): void {
    const insert = this.editing.insert;

    if (!this.grid || !insert || this.insertBlocked() || !this.commit() || this.busy()) return;
    this.closeRowEditor = openRowDialog(this.app, async () => ({ editing: this.editing, insert: await insert() }), () => {
      this.deferred = true;
    }, () => {
      this.closeRowEditor = undefined;
      this.updateButtons();
      if (this.insert && this.grid) this.insert.focus();
      else this.grid?.focus();
      this.flushRefresh();
    });
  }

  private canEdit(row: EditRow, field: string): boolean {
    if (this.closeRowEditor || this.partial || (this.error && !this.apply && !this.editing.direct) || (this.saving && this.apply)) return false;

    return this.editing.fields.includes(field) && this.editing.canEdit?.(row, field) !== false;
  }

  private toggleCheckbox(grid: EditableGrid, index: number, cell: number): void {
    const row = grid.getDataItem(index);
    const field = String(grid.getColumns()[cell].field);

    if (row && this.canEdit(row, field) && this.commit()) {
      const before = row[field];
      const value = checkboxText(before, !isChecked(before));

      grid.setActiveCell(index, cell, false);
      row[field] = value;
      this.change([{ row, field, before, value }]);
    }

    grid.updateCell(index, cell);
    grid.focus();
  }

  private rowAction(grid: EditableGrid, index: number, cell: number): (() => void) | undefined {
    const row = grid.getDataItem(index);

    if (!row) return;
    const fields = grid.getColumns().map(column => String(column.field));
    const writable = fields.filter(field => this.canEdit(row, field));

    if (!writable.length) return;

    return () => {
      if (this.grid !== grid || grid.getDataItem(index) !== row || !this.commit()) return;
      grid.setActiveCell(index, cell, false);
      this.closeRowEditor = gridRowModal(this.app, row, fields, writable, this.editing, fields[cell], Boolean(this.apply), changes => {
        for (const change of changes) row[change.field] = change.value;
        this.change(changes);
        grid.updateRow(index);
      }, () => {
        this.closeRowEditor = undefined;
        this.updateButtons();
        this.grid?.focus();
        this.flushRefresh();
      });
    };
  }

  rememberSelection(): (() => void) | undefined {
    const grid = this.grid;
    const keys = this.editing.keys;
    const active = grid?.getActiveCell();

    if (!grid || !keys || !active) return;
    const prior = grid.getDataItem(active.row);

    if (!prior) return;

    return () => {
      for (let index = 0; index < grid.getDataLength(); index++) {
        const item = grid.getDataItem(index);

        if (keys.every(key => item[key] === prior[key])) {
          grid.setActiveCell(index, active.cell, false);

          return;
        }
      }

      grid.resetActiveCell();
    };
  }

  commit(): boolean {
    return this.grid?.getEditorLock().commitCurrentEdit() ?? true;
  }

  busy(): boolean {
    return Boolean(this.closeRowEditor) || this.saving || this.pending.size > 0 || Boolean(this.grid?.getCellEditor());
  }

  deferResize(): boolean {
    const editor = this.grid?.getCellEditor();

    if (!editor) return false;
    this.grid?.getActiveCellNode()?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (editor instanceof MultilineEditor) editor.position();

    return true;
  }

  deferRefresh(): boolean {
    if (!this.busy()) return false;
    this.deferred = true;

    return true;
  }

  private flushRefresh(): void {
    if (!this.deferred || this.busy()) return;
    this.deferred = false;
    void this.refresh?.();
  }

  highlight(): void {
    const grid = this.grid;

    this.updateInsertVisibility();
    if (!grid || !this.apply) return;
    const styles: Record<number, Record<string, string>> = {};

    if (this.pending.size) {
      const columns = grid.getColumns();

      for (let i = 0; i < grid.getDataLength(); i++) {
        const edits = this.pending.get(grid.getDataItem(i));

        if (edits) styles[i] = Object.fromEntries(columns.filter(c => edits.has(String(c.field))).map(c => [c.id, 'vaultquery-dirty']));
      }
    }

    grid.setCellCssStyles('vaultquery-drafts', styles);
  }

  private change(edits: GridChange[]): void {
    const { row } = edits[0];

    if (this.editing.direct) {
      try {
        void this.editing.save(edits);
        this.error = '';
      } catch (error) {
        for (const change of edits) row[change.field] = change.before;
        this.grid?.invalidate();
        this.error = getErrorMessage(error);
      }

      this.update();

      return;
    }

    const changes = this.pending.get(row) ?? new Map<string, GridChange>();

    for (const change of edits) {
      const prior = changes.get(change.field);

      if (prior) change.before = prior.before;
      if (change.value === formatUnknownValue(change.before)) {
        row[change.field] = change.before;
        changes.delete(change.field);
      } else changes.set(change.field, change);
    }

    if (changes.size) this.pending.set(row, changes);
    else this.pending.delete(row);
    this.update();
    if (!this.apply && !this.error) void this.save();
    this.flushRefresh();
  }

  private async save(): Promise<void> {
    if (this.saving || this.partial || !this.pending.size) return;
    this.saving = true;
    this.error = '';
    this.update();

    try {
      do {
        const batch = Array.from(this.pending.values()).flatMap(changes => [...changes.values()]);

        if (this.editing.keys?.includes('path') && batch.some(change => change.field === 'title')) this.deferred = true;
        this.pending.clear();

        try {
          await this.editing.save(batch);
        } catch (error) {
          for (const change of batch) {
            const changes = this.pending.get(change.row) ?? new Map<string, GridChange>();
            const newer = changes.get(change.field);

            if (newer) newer.before = change.before;
            else changes.set(change.field, change);
            this.pending.set(change.row, changes);
          }

          throw error;
        }
      } while (this.pending.size);
    } catch (error) {
      this.partial = error instanceof FileWriteApplyError && Boolean(error.completedPaths.length || error.unknownPaths.length);
      const progress = error instanceof FileWriteApplyError && this.partial
        ? `Files written: ${error.completedPaths.length}. Unconfirmed: ${error.unknownPaths.length}. `
        : '';

      this.error = progress + getErrorMessage(error);
    } finally {
      this.saving = false;
      this.update();
    }

    if (!this.error && this.apply) this.deferred = true;
    this.flushRefresh();
  }

  private updateButtons(): void {
    const idle = !this.pending.size && !this.error && !this.grid?.getCellEditor();

    if (this.discard) {
      this.discard.hidden = !this.apply && !this.error;
      this.discard.disabled = this.saving || idle;
      this.discard.textContent = this.error ? 'Discard and reload' : 'Cancel';
    }

    if (this.insert) this.insert.disabled = this.insertBlocked();
    if (this.apply) this.apply.disabled = this.saving || this.partial || idle;
  }

  private update(): void {
    const count = Array.from(this.pending.values()).reduce((total, changes) => total + changes.size, 0);

    this.highlight();

    this.updateButtons();

    if (this.summary) {
      this.summary.hidden = !count || Boolean(this.error);
      this.summary.textContent = count ? `${count} pending change${count === 1 ? '' : 's'}` : '';
    }

    this.errors.hidden = !this.error;
    this.errors.empty();
    if (this.error) BaseRenderer.renderError(this.errors, { title: 'Save failed', message: this.error }).setAttribute('role', 'alert');
  }
}
