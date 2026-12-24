import { cleanupRenderedOutput } from '../Renderers/RendererCleanup';
import { MarkdownRenderChild, Keymap } from 'obsidian';
import type { App, MarkdownPostProcessorContext } from 'obsidian';

class VaultQueryBlock extends MarkdownRenderChild {
  unloaded = false;
  finishPending?: () => void;

  public onunload(): void {
    this.unloaded = true;
    this.finishPending?.();
    cleanupRenderedOutput(this.containerEl);
  }
}

const blocks = new WeakMap<HTMLElement, VaultQueryBlock>();

export function trackPendingWork(container: HTMLElement, cleanup: () => void): () => void {
  const block = blocks.get(container);

  if (!block) return cleanup;
  block.finishPending?.();

  const finish = () => {
    if (block.finishPending !== finish) return;
    block.finishPending = undefined;
    cleanup();
  };

  block.finishPending = finish;

  return finish;
}

export function isBlockUnloaded(container: HTMLElement): boolean {
  return blocks.get(container)?.unloaded ?? false;
}

export function createVaultQueryCodeBlockContainer(el: HTMLElement, ctx: MarkdownPostProcessorContext): HTMLElement | null {
  if (el.closest('.display-only')) {
    return null;
  }

  cleanupRenderedOutput(el);
  el.empty();
  const container = el.createDiv({ cls: 'vaultquery-container' });

  trackVaultQueryBlock(container, ctx);

  return container;
}

export function trackVaultQueryBlock(container: HTMLElement, ctx: MarkdownPostProcessorContext): void {
  const block = new VaultQueryBlock(container);

  blocks.set(container, block);
  ctx.addChild(block);
}

export function createOpenFileHandler(app: App, sourcePath: string): import('../Renderers/BaseRenderer').OpenFile {
  const open = (path: string, event?: MouseEvent) => {
    void app.workspace.openLinkText(path, sourcePath, event ? Keymap.isModEvent(event) : false);
  };

  open.hover = (linktext: string, event: MouseEvent, targetEl: HTMLElement) => {
    app.workspace.trigger('hover-link', { event, source: 'vaultquery', hoverParent: targetEl, targetEl, linktext, sourcePath });
  };

  return open;
}

export class RenderVersionGuard {
  private versions = new WeakMap<HTMLElement, number>();

  public begin(container: HTMLElement): number {
    const version = (this.versions.get(container) ?? 0) + 1;

    this.versions.set(container, version);

    return version;
  }

  public isCurrent(container: HTMLElement, version: number): boolean {
    return this.versions.get(container) === version;
  }
}
