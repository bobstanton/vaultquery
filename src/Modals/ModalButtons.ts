import type { Modal } from 'obsidian';

export function modalButtons(modal: Modal, label: string, form?: HTMLFormElement): HTMLButtonElement {
  const buttons = (form ?? modal.contentEl).createDiv({ cls: 'modal-button-container' });

  buttons.createEl('button', { cls: 'mod-cancel', attr: { type: 'button' }, text: 'Cancel' }).onclick = () => modal.close();

  return buttons.createEl('button', { cls: 'mod-cta', attr: { type: form ? 'submit' : 'button' }, text: label });
}
