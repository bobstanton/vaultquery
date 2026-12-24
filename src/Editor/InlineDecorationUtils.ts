import { RangeSetBuilder, EditorState } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { editorInfoField, editorLivePreviewField } from 'obsidian';
import type { VaultQueryPluginContext } from '../types/PluginContext';

export interface InlineMatch<T> {
  from: number;
  to: number;
  value: T;
}

export interface InlineSyntax<T> {
  regex: RegExp;
  parseMatch: (match: RegExpExecArray) => T | null;
}

interface InlineExtensionOptions<T> {
  plugin: VaultQueryPluginContext;
  enabled?: () => boolean;
  syntax: InlineSyntax<T>;
  createWidget: (value: T, plugin: VaultQueryPluginContext, sourcePath: string) => WidgetType;
}

function sourcePath(state: EditorState): string {
  return state.field(editorInfoField, false)?.file?.path ?? '';
}

function* findInlineMatches<T>(view: EditorView, syntax: InlineSyntax<T>): Generator<InlineMatch<T>> {
  const { state } = view;
  const tree = syntaxTree(state);
  let lastLine = 0;

  for (const range of view.visibleRanges) {
    const end = state.doc.lineAt(range.to).number;

    for (let n = Math.max(lastLine + 1, state.doc.lineAt(range.from).number); n <= end; n++) {
      lastLine = n;
      const line = state.doc.line(n);

      for (const match of line.text.matchAll(syntax.regex)) {
        const from = line.from + match.index;
        const to = from + match[0].length;

        if (state.selection.ranges.some(selection => selection.from <= to && selection.to >= from)) continue;
        let node = tree.resolve(from + 1, 1);

        while (node.parent && !/codeblock|FencedCode|frontmatter/i.test(node.name)) node = node.parent;
        if (/codeblock|FencedCode|frontmatter/i.test(node.name)) continue;
        const value = syntax.parseMatch(match);

        if (value !== null) yield { from, to, value };
      }
    }
  }
}

export function createInlineDecorationExtension<T>(options: InlineExtensionOptions<T>) {
  const { plugin } = options;

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private sourcePath = '';

      public constructor(view: EditorView) {
        this.sourcePath = sourcePath(view.state);
        this.decorations = this.buildDecorations(view, options.enabled?.() ?? true);
      }

      update(update: ViewUpdate) {
        const enabled = options.enabled?.() ?? true;

        if (!enabled) {
          this.decorations = Decoration.none;

          return;
        }

        const path = sourcePath(update.state);

        if (path !== this.sourcePath || update.docChanged || update.viewportChanged || update.selectionSet
          || syntaxTree(update.state) !== syntaxTree(update.startState) || update.state.field(editorLivePreviewField) !== update.startState.field(editorLivePreviewField)) {
          this.sourcePath = path;
          this.decorations = this.buildDecorations(update.view, enabled);
        }
      }

      private buildDecorations(view: EditorView, enabled: boolean): DecorationSet {
        if (!enabled || !this.sourcePath || !view.state.field(editorLivePreviewField)) {
          return Decoration.none;
        }

        const builder = new RangeSetBuilder<Decoration>();

        for (const match of findInlineMatches(view, options.syntax)) {
          builder.add(match.from, match.to, Decoration.replace({
            widget: options.createWidget(match.value, plugin, this.sourcePath),
            inclusive: false,
          }));
        }

        return builder.finish();
      }
    },
    {
      decorations: (v) => v.decorations,
    }
  );
}
