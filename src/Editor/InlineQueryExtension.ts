import { MarkdownRenderChild } from 'obsidian';
import type { MarkdownPostProcessorContext } from 'obsidian';
import { QueryRefreshRegistry } from '../Renderers/QueryRefreshRegistry';
import { EditorView, WidgetType } from '@codemirror/view';
import type { VaultQueryPluginContext } from '../types/PluginContext';
import { isSelectOnly } from '../utils/SQLParsingUtils';
import { logger as rootLogger } from '../utils/logger';
import { scalarFromResults } from '../utils/ResultFormatUtils';
import { processReadingViewInlineCode } from './InlineMarkdownUtils';
import { createInlineDecorationExtension } from './InlineDecorationUtils';
import type { InlineSyntax } from './InlineDecorationUtils';
import { createInlineSpan, setInlineSpanError, setInlineSpanValue } from './InlineDomState';
import { waitForInlineVaultQueryReady } from './InlineVaultQueryReadiness';

const logger = rootLogger.scope('InlineQueries');
const INLINE_QUERY_CLASS = 'vaultquery-inline-query';

const INLINE_QUERY_PATTERN = String.raw`vq\{([^\`\n]+)\}`;

const INLINE_QUERY_SYNTAX: InlineSyntax<string> = {
  regex: new RegExp(`\`${INLINE_QUERY_PATTERN}\``, 'g'),
  parseMatch: (match) => match[1].trim(),
};

const INLINE_QUERY_TEXT_REGEX = new RegExp(`^${INLINE_QUERY_PATTERN}$`);

function parseInlineQueryText(text: string): string | null {
  const match = text.match(INLINE_QUERY_TEXT_REGEX);

  return match?.[1].trim() || null;
}

async function resolveInlineQuery(plugin: VaultQueryPluginContext, sql: string, sourcePath: string): Promise<string> {
  if (!isSelectOnly(sql)) {
    throw new Error('Inline queries only support SELECT/WITH statements');
  }

  const api = await waitForInlineVaultQueryReady(plugin);
  const results = await api.query(sql, sourcePath);

  return scalarFromResults(results);
}

function createInlineQueryElement(owner: Document, plugin: VaultQueryPluginContext, sql: string, sourcePath: string, errorLabel: string): HTMLElement {
  const span = createInlineSpan(owner, INLINE_QUERY_CLASS, sql);

  let version = 0;

  const refresh = async () => {
    const current = ++version;

    try {
      const value = await resolveInlineQuery(plugin, sql, sourcePath);

      if (current !== version) return;
      setInlineSpanValue(span, INLINE_QUERY_CLASS, value);
    }
    catch (error) {
      if (current !== version) return;
      logger.error('Inline query failed', error);
      setInlineSpanError(span, INLINE_QUERY_CLASS, error, errorLabel);
    }
  };

  QueryRefreshRegistry.register(span, { sql, onRefresh: refresh, autoRefresh: plugin.settings.autoRefreshOnIndexChange, smallResult: true, visibleOnly: true });
  void refresh();

  return span;
}

class InlineQueryWidget extends WidgetType {
  public constructor(private sql: string, private plugin: VaultQueryPluginContext, private sourcePath: string) {
    super();
  }

  toDOM(view: EditorView): HTMLElement {
    return createInlineQueryElement(view.dom.ownerDocument, this.plugin, this.sql, this.sourcePath, 'Query error');
  }

  destroy(dom: HTMLElement): void {
    QueryRefreshRegistry.unregister(dom);
  }

  eq(other: InlineQueryWidget): boolean {
    return this.sql === other.sql && this.sourcePath === other.sourcePath;
  }
}

export function createInlineQueryExtension(plugin: VaultQueryPluginContext) {
  return createInlineDecorationExtension({
    plugin,
    syntax: INLINE_QUERY_SYNTAX,
    createWidget: (sql, pluginContext, sourcePath) => new InlineQueryWidget(sql, pluginContext, sourcePath),
  });
}

export function processReadingViewInlineQueries(plugin: VaultQueryPluginContext, element: HTMLElement, context: MarkdownPostProcessorContext): void {
  processReadingViewInlineCode(element, (text) => {
    const sql = parseInlineQueryText(text);

    if (!sql || !context.sourcePath) return null;
    const span = createInlineQueryElement(element.ownerDocument, plugin, sql, context.sourcePath, 'Query error');
    const child = new MarkdownRenderChild(span);

    child.register(() => QueryRefreshRegistry.unregister(span));
    context.addChild(child);

    return span;
  });
}
