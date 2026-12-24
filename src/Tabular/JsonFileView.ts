import type { AcceptsExtension } from 'obsidian-file-view/pane';
import type { WorkspaceLeaf } from 'obsidian';
import { json, jsonLanguage } from '@codemirror/lang-json';
import type { SyntaxNode } from '@lezer/common';
import { BaseRenderer } from '../Renderers/BaseRenderer';
import type { VaultQuerySettings } from '../Settings/Settings';
import { getErrorMessage } from '../utils/ErrorMessages';
import { SourceFileView } from './SourceFileView';
import { sourceDocument } from 'obsidian-file-view/editor';
import { describeBranch } from './JsonTree';
import { checkDataFileSize, dataFileParseLimits, dataFileUtf8ByteLength } from './TabularLimits';

function renderTree(parent: HTMLElement, content: string, jump: (offset: number) => void): void {
  const doc = sourceDocument(content);
  const source = doc.toString().replace(/^\uFEFF/, ' ');

  JSON.parse(source);
  const root = jsonLanguage.parser.parse(source).topNode.firstChild;
  const tree = parent.createDiv('vq-json-tree ofv-gutter');

  tree.setCssProps({ '--vq-json-digits': String(doc.lines).length + 'ch' });

  function render(container: HTMLElement, node: SyntaxNode, label: string, depth: number, offset = node.from): void {
    const branch = node.name === 'Array' || node.name === 'Object';
    const row = branch ? container.createEl('details') : container.createDiv();
    const line = branch ? row.createEl('summary') : row;
    const number = doc.lineAt(offset).number;

    line.addClass('vq-json-line');
    const button = line.createEl('button', { cls: 'vq-json-number ofv-line-number', text: String(number), attr: { 'aria-label': 'Go to source line ' + number } });

    if (!depth) button.addClass('is-active');

    button.onclick = event => {
      tree.querySelector('.vq-json-number.is-active')?.removeClass('is-active');
      button.addClass('is-active');
      event.preventDefault();
      event.stopPropagation();
      jump(offset);
    };

    line.createSpan({ cls: branch ? 'ofv-fold-column ofv-fold' : 'ofv-fold-column', attr: { 'aria-hidden': 'true' } });
    const body = line.createSpan('vq-json-body');

    body.setCssProps({ '--vq-json-indent': depth * 1.4 + 'em' });
    body.createSpan({ cls: 'vq-json-key', text: label });

    if (!branch) {
      body.createSpan({ cls: 'vq-json-' + node.name, text: source.slice(node.from, node.to) });

      return;
    }

    const { count, summary } = describeBranch(source, node);

    body.createSpan({ cls: 'vq-json-kind', text: count });
    if (summary) body.createSpan({ cls: 'vq-json-summary', text: summary });
    const children = row.createDiv();
    let next = node.firstChild?.nextSibling;
    let index = 0;
    const page = () => {
      const end = index + 100;

      while (next && next.to < node.to && index < end) {
        const child = next;

        next = child.nextSibling;
        if (child.name === ',') continue;
        if (child.name === 'Property' && child.firstChild && child.lastChild) {
          render(children, child.lastChild, source.slice(child.firstChild.from, child.firstChild.to), depth + 1, child.from);
        } else render(children, child, String(index), depth + 1);
        index++;
      }

      if (next && next.to < node.to) {
        const more = children.createEl('button', { text: 'Show more' });

        more.onclick = () => { more.remove(); page(); };
      }
    };

    row.addEventListener('toggle', page, { once: true });
    if (!depth) row.setAttribute('open', '');
  }

  if (root) render(tree, root, 'Root', 0);
}

export class JsonFileView extends SourceFileView {
  static readonly type = 'vaultquery-json';

  constructor(leaf: WorkspaceLeaf, settings: VaultQuerySettings, accepts: AcceptsExtension) {
    super(leaf, settings, accepts, 'JSON');
    this.contentEl.addClass('vq-file-view');
  }

  protected override language() { return json(); }

  getViewType(): string { return JsonFileView.type; }

  protected renderPreview(source: string): void {
    this.clearPreview();
    const path = this.file?.path ?? '';

    try {
      checkDataFileSize(path, dataFileUtf8ByteLength(source, path), dataFileParseLimits(this.settings.dataFileMaxSizeMiB));
      renderTree(this.table, source, offset => this.showSource(offset));
    } catch (error) {
      BaseRenderer.renderError(this.table, { title: 'JSON preview unavailable', message: getErrorMessage(error) });
      this.addEditSourceButton(this.table);
    }
  }
}
