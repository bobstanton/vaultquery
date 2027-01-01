import { DateValue, RenderContext } from 'obsidian';
import { isValidIsoDate } from './ResultFormatUtils';

export { isValidIsoDate };

export function formattedDate(value: string, parent: HTMLElement): string {
  const date = DateValue.parseFromString(value);

  if (!date) return '';
  const win = parent.ownerDocument.defaultView ?? window;
  const el = win.createSpan();

  date.renderTo(el, new RenderContext());

  return el.textContent ?? '';
}

export function isValidIsoDateTime(value: string): boolean {
  return isValidIsoDate(value.slice(0, 10))
    && /^T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value.slice(10))
    && Number.isFinite(Date.parse(value));
}
