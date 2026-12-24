import { formattedDate } from '../utils/DateDisplay';
import { AbstractInputSuggest, DropdownComponent, SliderComponent, TextComponent, setIcon, setTooltip } from 'obsidian';
import type { App } from 'obsidian';
import { BUILTIN_CONTROL_RULES, isParameterRange, splitLabel } from './ParameterBuiltins';
import { formatUnknownValue } from '../utils/ResultFormatUtils';
import { createRangeScale, snapToStep } from './ParameterRangeScale';
import type { BuiltinControl } from './ParameterBuiltins';
import { changedNames } from './ParameterDefinitions';
import type { VaultQueryParameterScope } from './ParameterScope';
import type { ParameterControlContext, ParameterControlExtension, ParameterControlsOptions, ParameterDefinition, ParameterDisplay, ParameterRange, RenderedParameterControls } from './ParameterTypes';

type Renderer = (item: HTMLElement, context: ParameterControlContext, app: App) => ParameterDisplay;

const PERCENTAGE_WIDTH = /^(?:\d+(?:\.\d+)?|\.\d+)%$/;
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}[︎️]?|\p{Emoji_Presentation}|\p{Emoji_Modifier}|‍|[0-9#*]️?⃣|[\u{E0020}-\u{E007F}])+$/u;

export function builtinParameterControls(app: App): ParameterControlExtension[] {
  return BUILTIN_CONTROL_RULES.map(rule => ({ ...rule, render: (item, context) => RENDERERS[rule.control](item, context, app) }));
}

export function renderParameterControls(scope: VaultQueryParameterScope, host: HTMLElement, options: ParameterControlsOptions): RenderedParameterControls {
  const layout = options.layout ?? 'horizontal';
  const strip = host.createDiv({ cls: `vaultquery-params vaultquery-params-${layout}` });
  const items = new Map<string, { item: HTMLElement; cleanups: Array<() => void>; display?: ParameterDisplay; origin: object }>();
  let shown: readonly ParameterDefinition[] = [];

  if (options.collapsed !== undefined) renderCollapseToggle(strip, layout, scope, options.collapsed);

  const renderItem = (definition: ParameterDefinition, item: HTMLElement): void => {
    const cleanups: Array<() => void> = [];
    const origin = {};
    const extension = scope.registry.control(definition.control);
    const context = (reportOrigin: object | undefined): ParameterControlContext => ({
      definition,
      key: `${scope.key}:${definition.name}`,
      getValue: () => scope.values([definition.name])[definition.name],
      report: (raw, reportOptions) => scope.set({ [definition.name]: raw }, { continuous: reportOptions?.continuous, origin: reportOrigin }),
      register: cleanup => cleanups.push(cleanup),
    });

    item.className = `vaultquery-param vaultquery-param-${definition.control}`;
    item.setAttr('data-param-name', definition.name);
    item.setAttr('data-param-type', definition.type);
    item.setAttr('data-param-control', definition.control);

    if (definition.width) {
      item.addClass('vaultquery-param-custom-width');
      item.style.setProperty('--vaultquery-param-width', definition.width);
      if (PERCENTAGE_WIDTH.test(definition.width)) item.addClass('vaultquery-param-percentage-width');
    }

    renderLabel(item, definition.label);
    const display = extension?.render(item, context(origin));

    for (const key of scope.registry.keyExtensions()) {
      if (definition.extra[key.key] !== undefined) key.decorate?.(item, context(undefined));
    }

    items.set(definition.name, { item, cleanups, display, origin });
  };

  const clearItem = (name: string): void => {
    const entry = items.get(name);

    entry?.cleanups.forEach(cleanup => cleanup());
    entry?.item.remove();
    items.delete(name);
  };

  const errorsEl = (): void => {
    strip.querySelectorAll(':scope > .vaultquery-param-error').forEach(element => element.remove());
    for (const error of scope.errors) strip.createDiv({ cls: 'vaultquery-param-error', text: error });
  };

  const sync = (): void => {
    const definitions = options.includeNote ? scope.definitions : scope.localDefinitions;
    const sameNames = definitions.length === items.size && definitions.every(definition => items.has(definition.name));

    if (!sameNames) {
      for (const name of [...items.keys()]) clearItem(name);

      for (const definition of definitions) {
        const item = strip.createDiv();

        renderItem(definition, item);
      }
    } else {
      const changed = changedNames(shown, definitions);

      for (const definition of definitions.filter(candidate => changed.has(candidate.name))) {
        const entry = items.get(definition.name);

        if (!entry) continue;

        entry.cleanups.forEach(cleanup => cleanup());
        entry.item.empty();
        renderItem(definition, entry.item);
      }
    }

    shown = definitions;
    errorsEl();
  };

  sync();

  const off = scope.onChange(change => {
    if (change.definitions) sync();

    for (const name of change.names) {
      const entry = items.get(name);

      if (entry && change.origin !== entry.origin) entry.display?.(scope.values([name])[name]);
    }
  });

  return {
    dispose: () => {
      off();
      for (const name of [...items.keys()]) clearItem(name);
      strip.remove();
    },
  };
}

function renderLabel(item: HTMLElement, label: string): void {
  const { text, context } = splitLabel(label);
  const labelEl = item.createSpan({ cls: 'vaultquery-param-label' });

  labelEl.createSpan({ text });
  if (context) labelEl.createSpan({ cls: 'vaultquery-param-label-context', text: context });
}

function renderCollapseToggle(strip: HTMLElement, layout: string, scope: VaultQueryParameterScope, initial: boolean): void {
  const button = strip.createEl('button', { cls: 'clickable-icon vaultquery-param-collapse', attr: { type: 'button' } });

  const apply = (collapsed: boolean): void => {
    const label = collapsed ? 'Show parameters' : 'Hide parameters';

    strip.toggleClass('is-collapsed', collapsed);
    setIcon(button, collapsed ? 'sliders-horizontal' : layout === 'vertical' ? 'chevron-up' : 'chevron-left');
    button.setAttr('aria-expanded', String(!collapsed));
    button.setAttr('aria-label', label);
    setTooltip(button, label, { placement: 'top' });
  };

  apply(scope.collapsed ?? initial);

  button.addEventListener('click', () => {
    const collapsed = !strip.hasClass('is-collapsed');

    scope.setCollapsed(collapsed);
    apply(collapsed);
  });
}

const renderSlider: Renderer = (item, context) => {
  const { definition } = context;
  const hitArea = item.createDiv({ cls: 'vaultquery-param-slider-hit-area' });
  const { min = 0, max = 100, step = 1 } = definition;
  const slider = new SliderComponent(hitArea).setLimits(min, max, step).setValue(Number(context.getValue()));
  const onInput = (): void => context.report(Number(slider.sliderEl.value), { continuous: true });

  slider.sliderEl.addClass('vaultquery-param-input');
  slider.sliderEl.addEventListener('input', onInput);
  slider.sliderEl.addEventListener('change', () => context.report(Number(slider.sliderEl.value)));

  hitArea.addEventListener('click', event => {
    if (event.target === slider.sliderEl || max <= min) return;
    const bounds = hitArea.getBoundingClientRect();
    const value = snapToStep((event.clientX - bounds.left) / bounds.width, min, max, step);

    slider.setValue(value);
    context.report(value);
  });

  return value => { slider.setValue(Number(value)); };
};

const renderRange: Renderer = (item, context) => {
  const scale = createRangeScale(context.definition);
  const initial = context.getValue();
  const start = isParameterRange(initial) ? initial : { min: scale.min, max: scale.max };
  const format = (value: ParameterRange): string => `${scale.format(value.min)}-${scale.format(value.max)}`;
  let valueLabel: HTMLElement | undefined;

  if (context.definition.showValue !== false) {
    valueLabel = item.createSpan({ cls: 'vaultquery-param-value', text: format(start) });
    valueLabel.style.minWidth = `${Math.max(scale.format(scale.min).length, scale.format(scale.max).length) * 2 + 1}ch`;
  }

  const track = item.createDiv({ cls: 'vaultquery-param-range-track' });
  const attrs = { type: 'range', min: String(scale.input.min), max: String(scale.input.max), step: String(scale.input.step) };
  const low = track.createEl('input', { cls: 'vaultquery-param-input vaultquery-param-range-low', attr: attrs });
  const high = track.createEl('input', { cls: 'vaultquery-param-input vaultquery-param-range-high', attr: attrs });

  const paint = (): void => {
    const span = scale.input.max - scale.input.min;
    const percent = (input: HTMLInputElement, fallback: number): number => span > 0 ? Math.max(0, Math.min(100, (Number(input.value) - scale.input.min) / span * 100)) : fallback;

    track.style.setProperty('--vaultquery-range-low', `${percent(low, 0)}%`);
    track.style.setProperty('--vaultquery-range-high', `${percent(high, 100)}%`);
  };

  const show = (value: ParameterRange): void => {
    low.value = String(scale.toInput(value.min));
    high.value = String(scale.toInput(value.max));
    valueLabel?.setText(format(value));
    paint();
  };

  const read = (): ParameterRange => {
    if (Number(low.value) > Number(high.value)) [low.value, high.value] = [high.value, low.value];
    const value = { min: scale.fromInput(Number(low.value)), max: scale.fromInput(Number(high.value)) };

    valueLabel?.setText(format(value));
    paint();

    return value;
  };

  show(start);

  for (const input of [low, high]) {
    input.addEventListener('input', () => context.report(read(), { continuous: true }));
    input.addEventListener('change', () => context.report(read()));
  }

  return value => { if (isParameterRange(value)) show(value); };
};

const showText = (text: TextComponent): ParameterDisplay => value => { text.setValue(formatUnknownValue(value)); };

function renderTextInput(item: HTMLElement, context: ParameterControlContext, type?: string): TextComponent {
  const text = new TextComponent(item).setValue(formatUnknownValue(context.getValue())).onChange(value => context.report(value));

  if (type) text.inputEl.type = type;
  text.inputEl.addClass('vaultquery-param-input');

  return text;
}

const renderNumber: Renderer = (item, context) => {
  const text = renderTextInput(item, context, 'number');
  const { min, max, step } = context.definition;

  if (min !== undefined) text.inputEl.min = String(min);
  if (max !== undefined) text.inputEl.max = String(max);
  if (step !== undefined) text.inputEl.step = String(step);

  return showText(text);
};

const renderText: Renderer = (item, context) => showText(renderTextInput(item, context));

class OptionSuggest extends AbstractInputSuggest<string> {
  constructor(app: App, input: HTMLInputElement, private readonly options: readonly string[]) {
    super(app, input);
  }

  protected getSuggestions(query: string): string[] {
    const needle = query.trim().toLocaleLowerCase();

    if (!needle) return [...this.options];
    const startsWith = (option: string): number => Number(option.toLocaleLowerCase().startsWith(needle));

    return this.options.filter(option => option.toLocaleLowerCase().includes(needle)).sort((left, right) => startsWith(right) - startsWith(left));
  }

  renderSuggestion(value: string, el: HTMLElement): void {
    el.setText(value);
  }
}

const renderCombobox: Renderer = (item, context, app) => {
  const text = renderTextInput(item, context);
  const suggest = new OptionSuggest(app, text.inputEl, context.definition.options ?? []);

  suggest.onSelect(value => {
    text.setValue(value);
    context.report(value);
    suggest.close();
  });

  return showText(text);
};

const renderDropdown: Renderer = (item, context) => {
  const dropdown = new DropdownComponent(item);

  for (const option of context.definition.options ?? []) dropdown.addOption(option, option);
  dropdown.setValue(formatUnknownValue(context.getValue())).onChange(value => context.report(value));
  dropdown.selectEl.addClass('vaultquery-param-input');

  return value => { dropdown.setValue(formatUnknownValue(value)); };
};

function optionButtons(group: HTMLElement, options: readonly string[], onClick: (option: string) => void): (isActive: (option: string) => boolean) => void {
  const buttons = options.map(option => {
    const button = group.createEl('button', { text: option, cls: 'vaultquery-param-segment', attr: { type: 'button' } });

    if (EMOJI_ONLY.test(option.trim())) button.addClass('is-emoji');
    button.addEventListener('click', () => onClick(option));

    return [option, button] as const;
  });

  return isActive => { for (const [option, button] of buttons) button.toggleClass('is-active', isActive(option)); };
}

const renderSegmented: Renderer = (item, context) => {
  const group = item.createDiv({ cls: 'vaultquery-param-segments' });

  const paint = optionButtons(group, context.definition.options ?? [], option => {
    paint(candidate => candidate === option);
    context.report(option);
  });

  const show: ParameterDisplay = value => paint(option => option === formatUnknownValue(value));

  show(context.getValue());

  return show;
};

const renderMultiselect: Renderer = (item, context) => {
  const group = item.createDiv({ cls: 'vaultquery-param-segments vaultquery-param-chips' });
  const options = context.definition.options ?? [];
  const selected = new Set<string>();

  const paint = optionButtons(group, options, option => {
    if (!selected.delete(option)) selected.add(option);
    paint(candidate => selected.has(candidate));
    context.report(options.filter(candidate => selected.has(candidate)));
  });

  const show: ParameterDisplay = value => {
    selected.clear();
    if (Array.isArray(value)) value.forEach(option => selected.add(option));
    paint(candidate => selected.has(candidate));
  };

  show(context.getValue());

  return show;
};

const renderToggle: Renderer = (item, context) => {
  const holder = item.createDiv({ cls: 'vaultquery-param-toggle-holder' });
  const button = holder.createEl('button', { cls: 'clickable-icon vaultquery-param-toggle-button', attr: { type: 'button', role: 'switch' } });
  const label = item.querySelector('.vaultquery-param-label');

  if (label) button.appendChild(label);
  const indicator = button.createSpan({ cls: 'checkbox-container', attr: { 'aria-hidden': 'true' } });
  let checked = false;

  const display = (value: unknown): void => {
    checked = Boolean(value);
    button.setAttribute('aria-checked', String(checked));
    indicator.toggleClass('is-enabled', checked);
  };

  display(context.getValue());

  button.addEventListener('click', () => {
    display(!checked);
    context.report(checked);
  });

  return display;
};

function temporalLabel(input: HTMLInputElement): string {
  if (!input.value) return '';
  if (input.type === 'date') return formattedDate(input.value, input);
  if (input.value.length > 5) return '';

  const reference = '2000-01-15';
  const date = formattedDate(reference, input);
  const datetime = formattedDate(reference + 'T' + input.value, input);

  return date && datetime.startsWith(date) ? datetime.slice(date.length).replace(/^[\s,\u060c]+/, '') : '';
}

function temporalSegment(holder: HTMLElement, type: 'date' | 'time', label: string, context: ParameterControlContext) {
  const segment = holder.createDiv({ cls: `vaultquery-param-temporal-segment vaultquery-param-temporal-${type}` });
  const icon = segment.createEl('button', { cls: 'vaultquery-param-temporal-icon', attr: { type: 'button', 'aria-label': `Open ${label.toLowerCase()} picker` } });
  const input = segment.createEl('input', { type, cls: 'vaultquery-param-input vaultquery-param-temporal-input', attr: { 'aria-label': label } });
  const display = segment.createSpan({ cls: 'vaultquery-param-temporal-display', attr: { 'aria-hidden': 'true', dir: 'auto' } });
  const refresh = () => {
    const text = temporalLabel(input);

    display.setText(text);
    input.classList.toggle('has-formatted-value', Boolean(text));
  };
  const win = holder.ownerDocument.defaultView;

  setIcon(icon, type === 'date' ? 'calendar-days' : 'clock-3');
  icon.addEventListener('click', () => input.showPicker());
  input.addEventListener('change', refresh);
  win?.addEventListener('focus', refresh);
  context.register(() => win?.removeEventListener('focus', refresh));

  return { input, set(value: string) { input.value = value; refresh(); } };
}

const temporal = (type: 'date' | 'time'): Renderer => (item, context) => {
  const holder = item.createDiv({ cls: 'vaultquery-param-temporal' });
  const field = temporalSegment(holder, type, context.definition.label, context);

  field.set(formatUnknownValue(context.getValue()));
  field.input.addEventListener('change', () => context.report(field.input.value));

  return value => field.set(formatUnknownValue(value));
};

const renderDateTime: Renderer = (item, context) => {
  const holder = item.createDiv({ cls: 'vaultquery-param-temporal vaultquery-param-temporal-datetime' });
  const date = temporalSegment(holder, 'date', `${context.definition.label} date`, context);
  const time = temporalSegment(holder, 'time', `${context.definition.label} time`, context);
  const report = (): void => {
    if (date.input.value && time.input.value) context.report(`${date.input.value}T${time.input.value}`);
  };
  const display: ParameterDisplay = value => {
    const [day = '', clock = ''] = formatUnknownValue(value).split('T');

    date.set(day);
    time.set(clock);
  };

  display(context.getValue());
  date.input.addEventListener('change', report);
  time.input.addEventListener('change', report);

  return display;
};

const RENDERERS: Record<BuiltinControl, Renderer> = {
  slider: renderSlider,
  range: renderRange,
  number: renderNumber,
  text: renderText,
  combobox: renderCombobox,
  dropdown: renderDropdown,
  segmented: renderSegmented,
  toggle: renderToggle,
  multiselect: renderMultiselect,
  date: temporal('date'),
  datetime: renderDateTime,
  time: temporal('time'),
};
