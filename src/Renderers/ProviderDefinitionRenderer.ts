import { BaseRenderer } from './BaseRenderer';
import { getErrorMessage } from '../utils/ErrorMessages';

type Cell = string | { text: string; title: string };

interface DefinitionCard {
  title: string;
  subtitle: string;
  metadata: Record<string, string | undefined>;
  columns: string[];
  refresh: () => Promise<void>;
}

export function databaseSize(bytes?: number): string {
  if (!bytes) return '-';

  return bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB';
}

export function renderProviderDefinition(container: HTMLElement, card: DefinitionCard) {
  container.addClass('vaultquery-provider-definition-container');
  const wrapper = container.createDiv({ cls: 'vaultquery-provider-definition' });
  const header = wrapper.createDiv({ cls: 'vaultquery-provider-definition-header' });
  const titleGroup = header.createDiv({ cls: 'vaultquery-provider-definition-title-group' });

  titleGroup.createEl('h3', { text: card.title });
  titleGroup.createDiv({ cls: 'vaultquery-provider-definition-subtitle', text: card.subtitle });
  const meta = header.createDiv({ cls: 'vaultquery-provider-definition-meta' });

  for (const [label, value] of Object.entries(card.metadata)) {
    if (!value) continue;
    const item = meta.createDiv({ cls: 'vaultquery-provider-definition-meta-item' });

    item.createSpan({ cls: 'vaultquery-provider-definition-meta-label', text: label });
    item.createSpan({ cls: 'vaultquery-provider-definition-meta-value', text: value });
  }

  addProviderRefreshButton(container, card.refresh);
  let body: HTMLTableSectionElement | undefined;

  return (cells: Cell[], status: string, error = false) => {
    if (!body) {
      const scroll = wrapper.createDiv({ cls: 'vaultquery-provider-status-table-wrapper' });

      containHorizontalTouchScroll(scroll);
      const table = scroll.createEl('table', { cls: 'vaultquery-table vaultquery-provider-status-table' });

      if (card.columns[1] === 'Rows') table.addClass('has-row-count');
      const headings = table.createEl('thead').createEl('tr');

      for (const text of [...card.columns, 'Status']) headings.createEl('th', { text });
      body = table.createEl('tbody');
    }

    const row = body.createEl('tr');

    for (const cell of cells) row.createEl('td', typeof cell === 'string' ? { text: cell } : cell);

    return row.createEl('td').createSpan({
      cls: 'vaultquery-provider-status-badge ' + (error ? 'is-error' : 'is-ok'),
      text: status,
    });
  };
}

function containHorizontalTouchScroll(element: HTMLElement): void {
  let startX = 0;
  let startY = 0;

  element.addEventListener('touchstart', (event) => {
    const touch = event.touches[0];

    if (!touch) return;
    startX = touch.clientX;
    startY = touch.clientY;
  }, { passive: true });

  element.addEventListener('touchmove', (event) => {
    const touch = event.touches[0];

    if (!touch) return;

    const deltaX = Math.abs(touch.clientX - startX);
    const deltaY = Math.abs(touch.clientY - startY);

    if (deltaX > deltaY) {
      event.stopPropagation();
    }
  }, { passive: true });
}

export function renderProviderError(container: HTMLElement, title: string, error: unknown, onRefresh: () => Promise<void>): void {
  container.addClass('vaultquery-container');
  container.addClass('vaultquery-provider-definition-container');

  BaseRenderer.renderError(container, {
    title,
    message: getErrorMessage(error),
  });

  addProviderRefreshButton(container, onRefresh);
}

function addProviderRefreshButton(container: HTMLElement, onRefresh: () => Promise<void>): void {
  container.querySelector('.vaultquery-floating-buttons')?.remove();
  const buttonContainer = container.createDiv('vaultquery-floating-buttons');

  BaseRenderer.addRefreshButton(buttonContainer, onRefresh);
}

export function renderProviderBlockMessage(container: HTMLElement, title: string, message: string): void {
  container.addClass('vaultquery-provider-definition-container');
  const wrapper = container.createDiv({ cls: 'vaultquery-provider-definition' });

  wrapper.createEl('h3', { text: title });
  wrapper.createEl('p', { text: message });
}
