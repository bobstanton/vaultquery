import { localDateTime } from 'placeholder-resolver/core';
import type { Column, EditorArguments, GridOption } from 'slickgrid';
import type { FieldEditor } from '../WriteSync/EditableFields';
import { formatIsoDateString, formatUnknownValue } from '../utils/ResultFormatUtils';
import { formattedDate, isValidIsoDate, isValidIsoDateTime } from '../utils/DateDisplay';
import { checkboxText, isChecked, tagNames } from './GridFields';

export type Suggestions = (field: string, kind: FieldEditor) => Promise<string[]>;

export function fieldSuggestions(values: string[], query: string, initial: string, field: string, kind: FieldEditor) {
  const multiple = kind === 'tag-list' || kind === 'tags' && field === 'tags';
  const prefix = multiple ? query.match(/^.*[\s,]/)?.[0] ?? '' : '';
  const current = query.slice(prefix.length);
  const needle = !multiple && query === initial ? '' : current.toLowerCase().replace(/^#/, '');
  const options: string[] = [];

  for (const name of values) {
    if (name.toLowerCase().includes(needle)) options.push(name);
    if (options.length === 50) break;
  }

  const selected = (value: string) => prefix + (current.startsWith('#') && !value.startsWith('#') ? '#' : '') + value;

  return { options, selected };
}

function dateInputText(value: string): string {
  return /(?:Z|[+-]\d\d:\d\d)$/.test(value) && isValidIsoDateTime(value)
    ? localDateTime(new Date(value), 'millisecond') : value;
}

export function fieldPresentation(parent: HTMLElement, kind: FieldEditor | undefined, value: unknown) {
  if (value == null || !kind || typeof kind !== 'string' || kind === 'text' || kind === 'multiline' || kind === 'checkbox') return;
  const text = formatUnknownValue(value);

  if (!text) return;
  if (kind === 'number') return { text };

  if (kind === 'date' || kind === 'datetime-local') {
    if (kind === 'date' ? !isValidIsoDate(text) : !isValidIsoDateTime(text)) return;

    if (kind === 'date') return { text: formatIsoDateString(text) };

    return { text: formattedDate(dateInputText(text).slice(0, 19), parent) || text };
  }

  if (kind === 'tags' || kind === 'tag-list') {
    const tags = tagNames(text).map(tag => '#' + tag);

    return { text: tags.join(' '), tags };
  }

  if (kind === 'links') {
    const link = text.startsWith('[[') && text.endsWith(']]') ? text.slice(2, -2) : text;
    const [target, label] = link.split('|');

    if (target) return { text: label || target, target };
  }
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

  const display = fieldPresentation(parent, kind, value);

  if (!display) return;
  const span = win.createSpan();

  if (kind === 'number') span.className = 'vaultquery-grid-number';
  if (display.tags) {
    for (const text of display.tags) span.createSpan({ cls: 'vaultquery-grid-tag', text });
  } else if (display.target) {
    span.createEl('a', { cls: 'internal-link slick-path-link', text: display.text, attr: { 'data-path': display.target, href: '#' } });
  } else span.textContent = display.text;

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
          const { options, selected } = fieldSuggestions(values, input.value, text, field, kind);

          list?.empty();
          for (const name of options) list?.createEl('option', { value: selected(name) });
        };

        input.addEventListener('input', update);
        update();
      }).catch(() => undefined);
    }, { once: true });
  }

  const read = () => {
    if ('checked' in input && kind === 'checkbox') return checkboxText(value, input.checked);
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
