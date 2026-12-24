import { SourceFileView as SharedSourceFileView } from 'obsidian-file-view';
import type { WorkspaceLeaf } from 'obsidian';
import type { AcceptsExtension } from 'obsidian-file-view/pane';
import type { VaultQuerySettings } from '../Settings/Settings';

export abstract class SourceFileView extends SharedSourceFileView {
  protected get table(): HTMLElement { return this.pane.host; }

  constructor(leaf: WorkspaceLeaf, protected readonly settings: VaultQuerySettings, override readonly canAcceptExtension: AcceptsExtension, format: 'CSV' | 'JSON') {
    super(leaf, {
      className: 'vaultquery-csv',
      previewClass: 'vaultquery-csv-table', sourceClass: 'vaultquery-csv-source',
      previewIcon: format === 'JSON' ? 'list-tree' : 'table',
      previewTitle: format === 'JSON' ? 'Show tree' : 'Show table',
    });
  }
}
