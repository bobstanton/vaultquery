import { localDateTime } from 'placeholder-resolver/core';
import type { Column, EditorArguments, GridOption } from 'slickgrid';
import type { FieldEditor } from '../WriteSync/EditableFields';
import { formatUnknownValue } from '../utils/ResultFormatUtils';
import { formattedDate, isValidIsoDate, isValidIsoDateTime } from '../utils/DateDisplay';
import { isChecked, tagNames } from './GridFields';

export type Suggestions = (field: string, kind: FieldEditor) => Promise<string[]>;

function dateInputText(value: string): string {
  return /(?:Z|[+-]\d\d:\d\d)$/.test(value) && isValidIsoDateTime(value)
    ? localDateTime(new Date(value), 'millisecond') : value;
}

export function fieldDisplay(parent: HTMLElement, field: string, kind: FieldEditor | undefined, value: unknown) {
  const win = parent.ownerDocument.defaultView ?? window;

  if (kind === 'checkbox') {
    const input = win.createEl('input', { type: 'checkbox', cls: 'vaultquery-grid-checkbox', attr: { 'aria-label': field } });

    input.tabIndex = -1;
    input.checked = isChecked(value);
    input.indeterminate = value == null;

    return input;
  }

  if (value == null || !kind || typeof kind !== 'string' || kind === 'text' || kind === 'multiline') return;
  const text = formatUnknownValue(value);

  if (!text) return;
  const span = win.createSpan();

  if (kind === 'number') {
    span.className = 'vaultquery-grid-number';
    span.textContent = text;
  } else if (kind === 'date' || kind === 'datetime-local') {
    if (kind === 'date' ? !isValidIsoDate(text) : !isValidIsoDateTime(text)) return;
    span.textContent = formattedDate(dateInputText(text).slice(0, 19), parent) || text;
  } else if (kind === 'tags' || kind === 'tag-list') {
    for (const tag of tagNames(text)) span.createSpan({ cls: 'vaultquery-grid-tag', text: '#' + tag });
  } else if (kind === 'links') {
    const link = text.startsWith('[[') && text.endsWith(']]') ? text.slice(2, -2) : text;
    const [target, label] = link.split('|');

    if (!target) return;
    span.createEl('a', { cls: 'internal-link slick-path-link', text: label || target, attr: { 'data-path': target, href: '#' } });
  }

  return span;
}

export function fieldControl(parent: HTMLElement, field: string, kind: FieldEditor, value: unknown, suggestions?: Suggestions) {
  const raw = formatUnknownValue(value);
  const text = kind === 'datetime-local' ? dateInputText(raw) : kind === 'tag-list' ? tagNames(raw).join(' ') : raw;
  const zoned = kind === 'datetime-local' && text !== raw;
  const input = typeof kind !== 'string' ? parent.createEl('select')
    : kind === 'multiline' ? parent.createEl('textarea')
    : parent.createEl('input', { type: kind === 'tags' || kind === 'tag-list' || kind === 'links' ? 'text' : kind });

  input.setAttribute('aria-label', field);

  if (typeof kind !== 'string') {
    if (!kind.includes(text)) input.createEl('option', { text, value: text });
    for (const option of kind) input.createEl('option', { text: option, value: option });
  }

  if ('checked' in input) {
    if (kind === 'number' || kind === 'datetime-local') input.step = 'any';
    if (kind === 'checkbox') input.checked = isChecked(value);
    if (kind === 'number' && text) input.required = true;
  }

  if (kind !== 'checkbox') input.value = text;
  let list: HTMLDataListElement | undefined;

  if ((kind === 'text' || kind === 'links' || kind === 'tags' || kind === 'tag-list') && suggestions) {
    input.addEventListener('focus', () => {
      void suggestions(field, kind).then(values => {
        if (!values.length || !input.isConnected) return;
        list = parent.createEl('datalist');
        list.id = 'vq-options-' + crypto.randomUUID();
        input.setAttribute('list', list.id);

        const update = () => {
          const prefix = kind === 'tag-list' || kind === 'tags' && field === 'tags' ? input.value.match(/^.*[\s,]/)?.[0] ?? '' : '';
          const filter = input.value.slice(prefix.length).toLowerCase();

          list?.empty();

          for (const name of values) {
            if (name.toLowerCase().includes(filter)) list?.createEl('option', { value: prefix + name });
            if (list && list.childElementCount >= 50) break;
          }
        };

        input.addEventListener('input', update);
        update();
      }).catch(() => undefined);
    }, { once: true });
  }

  const read = () => {
    if ('checked' in input && kind === 'checkbox') return String(input.checked);
    if (kind === 'tag-list') return JSON.stringify(tagNames(input.value));
    if (zoned && input.value && Number.isFinite(Date.parse(input.value))) return new Date(input.value).toISOString();

    return input.value;
  };
  const initial = read();

  return { input, read, changed: () => read() !== initial, destroy: () => { list?.remove(); input.remove(); } };
}

export function cellEditor(field: string, kind: FieldEditor, value: unknown, suggestions?: Suggestions) {
  return class TypedEditor<T, C extends Column<T>, O extends GridOption<C>> {
    private control: ReturnType<typeof fieldControl>;
    constructor(args: EditorArguments<T,C,O>) {
      this.control = fieldControl(args.container, field, kind, value, suggestions);
      this.control.input.addClass('vaultquery-field-control');
      this.control.input.addEventListener('keydown', event => {
        if (event instanceof KeyboardEvent && (event.key.startsWith('Arrow') || event.key === ' ')) event.stopPropagation();
      });
      this.focus();
    }
    init() {}
    loadValue() {}
    focus() { this.control.input.focus(); }
    destroy() { this.control.destroy(); }
    isValueChanged() { return this.control.changed(); }
    serializeValue() { return this.control.read(); }
    applyValue(row: Record<string, unknown>, state: string) { row[field] = state; }
    validate() {
      const input = this.control.input;

      return { valid: input.checkValidity(), msg: input.validationMessage };
    }
  };
}
