import { AbstractInputSuggest, type App, Modal, Notice, Setting, ToggleComponent } from 'obsidian';
import { modalButtons } from './ModalButtons';
import { GridFieldError, isChecked } from '../Renderers/GridFields';
import { formattedDate } from '../utils/DateDisplay';
import { getErrorMessage } from '../utils/ErrorMessages';
import type { GridInsert } from '../Renderers/GridInsert';
import { localDateTime } from 'placeholder-resolver/core';
import { fieldControl } from '../Renderers/FieldControl';
import type { EditRow, GridChange, RowFields } from '../Renderers/GridEditing';
import { formatUnknownValue } from '../utils/ResultFormatUtils';

export function multilineField(field: string, value: unknown): boolean {
  return field === 'content' || /[\r\n]/.test(formatUnknownValue(value));
}

export function editorText(value: string, original: unknown): string {
  return typeof original === 'string' && original.includes('\r\n') ? value.replace(/\n/g, '\r\n') : value;
}

function suggestValues(app: App, input: HTMLInputElement, multiple: boolean, load: () => Promise<string[]>) {
  const initial = input.value;
  let options: Promise<string[]> | undefined;
  let prefix = '';

  class FieldSuggest extends AbstractInputSuggest<string> {
    protected async getSuggestions(query: string) {
      const values = await (options ??= load().catch(() => []));

      if (!input.isConnected || input.ownerDocument.activeElement !== input || input.hasAttribute('aria-invalid') || input.value !== query) return [];
      prefix = multiple ? query.match(/^.*[\s,]/)?.[0] ?? '' : '';
      const needle = !multiple && query === initial ? '' : query.slice(prefix.length).toLowerCase().replace(/^#/, '');

      return values.filter(value => value.toLowerCase().includes(needle)).slice(0, 50);
    }

    renderSuggestion(value: string, el: HTMLElement) {
      el.setText(value);
    }
  }

  const suggest = new FieldSuggest(app, input);

  input.addEventListener('focus', () => {
    if (!input.hasAttribute('aria-invalid')) input.trigger('input');
  });
  suggest.onSelect(value => {
    input.value = prefix + value;
    input.trigger('change');
    suggest.close();
  });

  return suggest;
}

interface RowInput {
  setting: Setting;
  element: HTMLElement;
  read(): string;
  changed(): boolean;
  error(): string;
}

type PreparedRowForm = { editing: RowFields; insert: GridInsert } | {
  editing: RowFields;
  row: EditRow;
  fields: string[];
  writable: string[];
  save: (changes: GridChange[]) => Promise<string[]>;
};

export function openRowDialog(app: App, prepare: () => Promise<PreparedRowForm>, onSave: (paths: string[]) => void, onClose: () => void, beforeSave?: () => Promise<void>) {
  let closed = false;
  let close: (() => void) | undefined;
  const finish = () => {
    if (closed) return;
    closed = true;
    onClose();
  };

  void prepare().then(form => {
    if (closed) return;

    const submit = async (changes: GridChange[], values: Record<string, string>) => {
      await beforeSave?.();
      if (closed) return;
      const paths = 'insert' in form ? await form.insert.save(values) : await form.save(changes);

      if (!closed) onSave(paths);
    };

    if ('insert' in form) {
      const { insert } = form;

      close = gridRowModal(app, insert.initial, insert.fields, insert.fields, form.editing, 'path', false, submit, finish, insert);
    } else {
      close = gridRowModal(app, form.row, form.fields, form.writable, form.editing, form.writable[0], false, submit, finish);
    }
  }).catch(reason => {
    if (!closed) new Notice(getErrorMessage(reason));
    finish();
  });

  return () => {
    if (closed) return;
    if (close) close();
    else finish();
  };
}

export function gridRowModal(app: App, row: EditRow, fields: string[], writable: string[], editing: RowFields, active: string, staged: boolean, submit: (changes: GridChange[], values: Record<string, string>) => void | Promise<void>, onClose: () => void, insert?: GridInsert): () => void {
  const menus: AbstractInputSuggest<string>[] = [];
  const inputs = new Map<string, RowInput>();
  let saving = false;
  let closed = false;

  class RowModal extends Modal {
    override close() {
      if (!saving && !closed) super.close();
    }

    override onClose() {
      closed = true;
      for (const menu of menus) menu.close();
      onClose();
    }
  }

  const modal = new RowModal(app);

  modal.setTitle(insert ? 'Insert row' : 'Edit row');
  const form = modal.contentEl.createEl('form', { cls: 'vaultquery-row-form' });

  form.noValidate = true;

  for (const field of fields) {
    const setting = new Setting(form).setName(field);
    const value = row[field];

    if (!writable.includes(field)) {
      let text = formatUnknownValue(value);

      if (editing.timestamps && (field === 'created' || field === 'modified') && typeof value === 'number' && Number.isFinite(new Date(value).getTime())) {
        text = formattedDate(localDateTime(new Date(value), 'second'), setting.controlEl) || new Date(value).toLocaleString();
      }

      setting.controlEl.createSpan({ cls: 'vaultquery-row-value', text });
      continue;
    }

    const kind = field === 'path' && insert?.destinations ? insert.destinations : editing.editor?.(row, field) ?? 'text';

    if (kind === 'checkbox') {
      const initial = isChecked(value);
      const toggle = new ToggleComponent(setting.controlEl).setValue(initial);

      toggle.toggleEl.setAttribute('aria-label', field);
      inputs.set(field, { setting, element: toggle.toggleEl, read: () => String(toggle.getValue()), changed: () => toggle.getValue() !== initial, error: () => '' });
      continue;
    }

    const control = fieldControl(setting.controlEl, field, kind === 'text' && multilineField(field, value) ? 'multiline' : kind, value);
    const { input } = control;
    const load = editing.suggestions;

    if (load && 'checked' in input && input.type === 'text') {
      menus.push(suggestValues(app, input, kind === 'tag-list' || kind === 'tags' && field === 'tags', () => load(field, kind, row)));
    }

    if (typeof kind !== 'string') input.addClass('dropdown');
    if (input.tagName === 'TEXTAREA') setting.settingEl.addClass('vaultquery-row-multiline');
    if (insert) input.required = insert.required.includes(field) || Boolean(editing.required?.includes(field));
    else if (editing.required?.includes(field)) input.required = true;
    if (field === 'path' && insert?.required.includes(field) && 'placeholder' in input) input.placeholder = 'Folder/Note.md';

    if (kind === 'date' || kind === 'datetime-local') {
      const update = () => {
        setting.setDesc(input.value ? formattedDate(input.value.slice(0, 19), setting.descEl) : '');
      };

      input.addEventListener('input', update);
      update();
    }

    const clear = () => {
      if (!setting.errorEl) return;
      setting.setErrorMessage(null);
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
    };

    input.addEventListener('input', clear);
    input.addEventListener('change', clear);
    inputs.set(field, {
      setting, element: input, read: control.read, changed: control.changed,
      error: () => input.validity.badInput ? input.validationMessage : input.required && !input.value.trim() ? 'Required' : input.validationMessage,
    });
  }

  const error = form.createDiv({ cls: 'vaultquery-row-error', attr: { role: 'alert' } });

  modalButtons(modal, insert ? 'Insert' : staged ? 'Stage changes' : 'Save', form);

  const showError = ({ setting, element }: RowInput, message: string) => {
    setting.setErrorMessage(message);
    element.setAttribute('aria-invalid', 'true');

    if (setting.errorEl) {
      setting.errorEl.id = 'vq-error-' + crypto.randomUUID();
      element.setAttribute('aria-describedby', setting.errorEl.id);
    }
  };

  const report = (reason: unknown) => {
    const field = reason instanceof GridFieldError && inputs.get(reason.field);

    if (field) {
      showError(field, getErrorMessage(reason));
      field.element.focus();
    } else error.setText(getErrorMessage(reason));
  };

  form.onsubmit = event => {
    event.preventDefault();
    if (saving) return;
    error.empty();
    let invalid: HTMLElement | undefined;

    for (const control of inputs.values()) {
      const message = control.error();

      if (message) {
        showError(control, message);
        invalid ??= control.element;
      }
    }

    if (invalid) {
      invalid.focus();

      return;
    }

    const values = Object.fromEntries([...inputs].map(([field, control]) => [field, control.read()]));

    try {
      editing.validate?.({ ...row, ...values }, writable);
    } catch (reason) {
      report(reason);

      return;
    }

    const changes: GridChange[] = [];

    if (!insert) for (const [field, input] of inputs) {
      if (!input.changed()) continue;
      const before = row[field];
      const value = editorText(input.read(), before);

      if (value !== formatUnknownValue(before)) changes.push({ row, field, before, value });
    }

    const pending = insert || changes.length ? submit(changes, values) : undefined;

    if (!pending) {
      modal.close();

      return;
    }

    saving = true;
    form.inert = true;
    void pending.then(() => {
      saving = false;
      if (!closed) modal.close();
    }).catch(reason => {
      saving = false;
      form.inert = false;
      if (!closed) report(reason);
    });
  };

  modal.open();
  const missing = insert && form.querySelector<HTMLElement>(':required:invalid');

  (missing ?? inputs.get(active)?.element ?? inputs.get(writable[0])?.element)?.focus();

  return () => {
    saving = false;
    modal.close();
  };
}
