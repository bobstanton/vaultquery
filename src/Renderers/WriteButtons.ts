import { editActions } from 'obsidian-file-view/actions';

export function createWriteButtons(container: HTMLElement) {
  const actions = editActions(container, 'Apply changes', 'vaultquery-preview-buttons');

  actions.primary.addClass('vaultquery-apply-btn');
  actions.cancel.addClass('vaultquery-cancel-btn');

  return actions;
}
