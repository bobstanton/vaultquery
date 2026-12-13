import { syntaxTree } from '@codemirror/language';
import { RangeSetBuilder, EditorState, Transaction, Prec } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { PROVIDER_DEFINITION_LANGUAGES, VAULTQUERY_LANGUAGES, YAML_BLOCK_LANGUAGES } from '../Constants/EditorConstants';
import { REMOTE_DATA_LANGUAGES } from '../Constants/RemoteDataLanguages';
import { CHART_TYPES, CHART_RENDERERS } from '../Constants/BlockConfigCatalog';
import { highlightSql } from './SqlHighlightTokens';
import type { SqlHighlightKind } from './SqlHighlightTokens';
import { parseFenceLine } from '../utils/MarkdownFenceUtils';
import { REMOTE_BODY_BLOCK, remoteBlockScanner } from '../Providers/RemoteDataBlock';
import type { RemoteBlockLine } from '../Providers/RemoteDataBlock';
import { skipWhitespace } from '../utils/StringUtils';
import { findQuerySections } from '../utils/QueryParsingUtils';

const JS_KEYWORDS = new Set([
  'return', 'const', 'let', 'var', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'function', 'async', 'await',
  'try', 'catch', 'finally', 'throw', 'new', 'this', 'class', 'extends',
  'import', 'export', 'default', 'typeof', 'instanceof', 'in', 'of',
  'true', 'false', 'null', 'undefined', 'void',
]);

const JS_GLOBALS = new Set([
  'console', 'Math', 'JSON', 'Object', 'Array', 'String', 'Number',
  'Date', 'Map', 'Set', 'Promise', 'Error',
]);

const TEMPLATE_SCOPE_VARIABLES = new Set([
  'results', 'count', 'columns', 'h',
]);

const keywordMark = Decoration.mark({ class: 'cm-keyword' });
const functionMark = Decoration.mark({ class: 'cm-variableName cm-function' });
const typeMark = Decoration.mark({ class: 'cm-typeName' });
const stringMark = Decoration.mark({ class: 'cm-string' });
const numberMark = Decoration.mark({ class: 'cm-number' });
const operatorMark = Decoration.mark({ class: 'cm-operator' });
const commentMark = Decoration.mark({ class: 'cm-comment' });
const propertyMark = Decoration.mark({ class: 'cm-property cm-propertyName' });

const SQL_HIGHLIGHT_MARKS: Record<SqlHighlightKind, Decoration> = {
  comment: commentMark,
  string: stringMark,
  number: numberMark,
  keyword: keywordMark,
  function: functionMark,
  type: typeMark,
  name: propertyMark,
  operator: operatorMark,
};
const labelMark = Decoration.mark({ class: 'cm-meta' });

const noSpellcheckMark = Decoration.mark({
  attributes: {
    spellcheck: 'false',
    autocorrect: 'off',
    autocapitalize: 'off',
    'data-vaultquery-codeblock-text': 'true',
  }
});

const codeBlockLineMark = Decoration.line({
  attributes: {
    spellcheck: 'false',
    autocorrect: 'off',
    autocapitalize: 'off',
    'data-vaultquery-codeblock-line': 'true',
  }
});

interface TokenSink {
  add(start: number, end: number, mark: Decoration): void;
}

function builderTokenSink(baseOffset: number, builder: RangeSetBuilder<Decoration>): TokenSink {
  return {
    add: (start, end, mark) => builder.add(baseOffset + start, baseOffset + end, mark)
  };
}

interface DecorationRange {
  from: number;
  to: number;
  mark: Decoration;
}

function rangeTokenSink(baseOffset: number, ranges: DecorationRange[]): TokenSink {
  return {
    add: (start, end, mark) => ranges.push({ from: baseOffset + start, to: baseOffset + end, mark })
  };
}

function consumeLineComment(text: string, pos: number): number {
  while (pos < text.length && text[pos] !== '\n') pos++;

  return pos;
}

function consumeBlockComment(text: string, pos: number): number {
  pos += 2;
  while (pos < text.length - 1 && !(text[pos] === '*' && text[pos + 1] === '/')) pos++;

  return Math.min(pos + 2, text.length);
}

function consumeEscapedString(text: string, pos: number, quote: string): number {
  pos++;

  while (pos < text.length) {
    if (text[pos] === '\\' && pos + 1 < text.length) {
      pos += 2;
    }
    else if (text[pos] === quote) {
      pos++;
      break;
    }
    else {
      pos++;
    }
  }

  return pos;
}

function consumeWhile(text: string, pos: number, pattern: RegExp): number {
  while (pos < text.length && pattern.test(text[pos])) pos++;

  return pos;
}

function tokenizeComment(text: string, pos: number, sink: TokenSink, linePrefix: string): number | null {
  if (text.startsWith(linePrefix, pos)) {
    const end = consumeLineComment(text, pos);

    sink.add(pos, end, commentMark);

    return end;
  }

  if (text[pos] === '/' && text[pos + 1] === '*') {
    const end = consumeBlockComment(text, pos);

    sink.add(pos, end, commentMark);

    return end;
  }

  return null;
}

function addJsIdentifier(text: string, start: number, end: number, sink: TokenSink): void {
  const word = text.slice(start, end);

  if (JS_KEYWORDS.has(word)) {
    sink.add(start, end, keywordMark);
  }
  else if (JS_GLOBALS.has(word) || TEMPLATE_SCOPE_VARIABLES.has(word)) {
    sink.add(start, end, typeMark);
  }
  else {
    const lookAhead = skipWhitespace(text, end);

    sink.add(start, end, text[lookAhead] === '(' ? functionMark : propertyMark);
  }
}

type TokenRule = (text: string, pos: number, sink: TokenSink) => number | null;

function tokenizeCharacterStream(text: string, sink: TokenSink, rules: TokenRule[]): void {
  let pos = 0;

  while (pos < text.length) {
    if (/\s/.test(text[pos])) {
      pos++;
      continue;
    }

    const next = rules.reduce<number | null>((matched, rule) => matched ?? rule(text, pos, sink), null);

    pos = next ?? pos + 1;
  }
}

function commentRule(linePrefix: string): TokenRule {
  return (text, pos, sink) => tokenizeComment(text, pos, sink, linePrefix);
}

function numberOrIdentifierRule(isNumberStart: (text: string, pos: number) => boolean, numberPattern: RegExp, identifierStartPattern: RegExp, identifierPattern: RegExp, addIdentifier: (text: string, start: number, end: number, sink: TokenSink) => void): TokenRule {
  return (text, pos, sink) => {
    const char = text[pos];

    if (isNumberStart(text, pos)) {
      const start = pos;
      const end = consumeWhile(text, pos, numberPattern);

      sink.add(start, end, numberMark);

      return end;
    }

    if (identifierStartPattern.test(char)) {
      const start = pos;
      const end = consumeWhile(text, pos, identifierPattern);

      addIdentifier(text, start, end, sink);

      return end;
    }

    return null;
  };
}

function tokenizeSql(text: string, sink: TokenSink): void {
  for (const token of highlightSql(text)) sink.add(token.from, token.to, SQL_HIGHLIGHT_MARKS[token.kind]);
}

function tokenizeJavaScriptTokens(text: string, sink: TokenSink, parseTemplates: boolean): void {
  const templateRule: TokenRule = (source, pos, tokenSink) => {
    if (!parseTemplates || source[pos] !== '`') return null;

    return tokenizeTemplateString(source, pos, tokenSink);
  };

  tokenizeCharacterStream(text, sink, [
    commentRule('//'),
    templateRule,
    (source, pos, tokenSink) => {
      const quote = source[pos];

      if (quote !== "'" && quote !== '"' && quote !== '`') return null;
      const start = pos;
      const end = consumeEscapedString(source, pos, quote);

      tokenSink.add(start, end, stringMark);

      return end;
    },
    numberOrIdentifierRule((source, pos) => /\d/.test(source[pos]), /[\d.eExXa-fA-F_]/, /[a-zA-Z_$]/, /[a-zA-Z0-9_$]/, addJsIdentifier),
    (source, pos, tokenSink) => {
      if (source[pos] === '=' && source[pos + 1] === '>') {
        tokenSink.add(pos, pos + 2, operatorMark);

        return pos + 2;
      }

      if (!/[+\-*/%=<>!&|?:.]/.test(source[pos])) return null;
      const start = pos;

      pos++;
      while (pos < source.length && /[+\-*/%=<>!&|?:]/.test(source[pos])) pos++;
      tokenSink.add(start, pos, operatorMark);

      return pos;
    }
  ]);
}

function tokenizeTemplateString(text: string, pos: number, sink: TokenSink): number {
  const len = text.length;
  let stringStart = pos;

  pos++;

  while (pos < len) {
    if (text[pos] === '\\' && pos + 1 < len) {
      pos += 2;
    }
    else if (text[pos] === '$' && text[pos + 1] === '{') {
      if (pos > stringStart) {
        sink.add(stringStart, pos, stringMark);
      }

      sink.add(pos, pos + 2, operatorMark);
      pos += 2;

      let braceDepth = 1;
      const exprStart = pos;

      while (pos < len && braceDepth > 0) {
        if (text[pos] === '{') braceDepth++;
        else if (text[pos] === '}') braceDepth--;
        if (braceDepth > 0) pos++;
      }

      if (pos > exprStart) {
        tokenizeJavaScriptTokens(text.slice(exprStart, pos), { add: (from, to, mark) => sink.add(from + exprStart, to + exprStart, mark) }, false);
      }

      if (pos < len && text[pos] === '}') {
        sink.add(pos, pos + 1, operatorMark);
        pos++;
      }

      stringStart = pos;
    }
    else if (text[pos] === '`') {
      pos++;

      if (pos > stringStart) {
        sink.add(stringStart, pos, stringMark);
      }

      break;
    }
    else {
      pos++;
    }
  }

  return pos;
}

function tokenizeJavaScript(text: string, baseOffset: number, builder: RangeSetBuilder<Decoration>): void {
  tokenizeJavaScriptTokens(text, builderTokenSink(baseOffset, builder), true);
}

const CHART_TYPE_VALUES = new Set<string>(CHART_TYPES);
const CHART_RENDERER_VALUES = new Set<string>(CHART_RENDERERS);

interface YamlEntry {
  key: string;
  keyStart: number;
  keyEnd: number;
  colonIndex: number;
  value: string;
  valueStart: number;
}

function parseYamlEntry(text: string): YamlEntry | null {
  const colonIndex = text.indexOf(':');

  if (colonIndex === -1) return null;

  let keyStart = 0;

  while (keyStart < colonIndex && /\s/.test(text[keyStart])) keyStart++;
  const keyEnd = colonIndex;
  const key = text.slice(keyStart, keyEnd).trim().toLowerCase();

  let valueStart = colonIndex + 1;

  while (valueStart < text.length && /\s/.test(text[valueStart])) valueStart++;
  const value = text.slice(valueStart).trim();

  return { key, keyStart, keyEnd, colonIndex, value, valueStart };
}

function addYamlEntryScaffold(entry: YamlEntry, baseOffset: number, builder: RangeSetBuilder<Decoration>): void {
  if (entry.keyStart < entry.keyEnd) {
    builder.add(baseOffset + entry.keyStart, baseOffset + entry.keyEnd, propertyMark);
  }

  builder.add(baseOffset + entry.colonIndex, baseOffset + entry.colonIndex + 1, operatorMark);
}

function addYamlValue(entry: YamlEntry, baseOffset: number, builder: RangeSetBuilder<Decoration>, mark: Decoration): void {
  builder.add(baseOffset + entry.valueStart, baseOffset + entry.valueStart + entry.value.length, mark);
}

type YamlValueClassifier = (key: string, value: string) => Decoration;

function classifyConfigYamlValue(key: string, value: string): Decoration {
  if (key === 'type' && CHART_TYPE_VALUES.has(value.toLowerCase())) {
    return keywordMark;
  }

  if (key === 'renderer' && CHART_RENDERER_VALUES.has(value.toLowerCase())) {
    return keywordMark;
  }

  if (/^\d+(\.\d+)?$/.test(value)) {
    return numberMark;
  }

  return stringMark;
}

function classifyGenericYamlValue(_key: string, value: string): Decoration {
  if (/^(true|false)$/i.test(value)) {
    return keywordMark;
  }

  if (/^\d+(\.\d+)?$/.test(value)) {
    return numberMark;
  }

  return stringMark;
}

function tokenizeYamlConfigLine(text: string, baseOffset: number, builder: RangeSetBuilder<Decoration>, classifyValue: YamlValueClassifier): void {
  const entry = parseYamlEntry(text);

  if (!entry) return;

  addYamlEntryScaffold(entry, baseOffset, builder);
  if (!entry.value) return;

  addYamlValue(entry, baseOffset, builder, classifyValue(entry.key, entry.value));
}

function highlightJsonLine(text: string, offset: number, builder: RangeSetBuilder<Decoration>): void {
  const tokens = /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b|[{}[\],:]/g;

  for (const token of text.matchAll(tokens)) {
    const value = token[0];
    const end = token.index + value.length;
    let mark: Decoration;

    if (value.startsWith('"')) mark = /^\s*:/.test(text.slice(end)) ? propertyMark : stringMark;
    else if (/^[-\d]/.test(value)) mark = numberMark;
    else if (/^[a-z]/.test(value)) mark = keywordMark;
    else mark = operatorMark;

    builder.add(offset + token.index, offset + end, mark);
  }
}

function highlightRemoteLine(text: string, offset: number, builder: RangeSetBuilder<Decoration>, scanned: RemoteBlockLine): void {
  if (scanned.kind === 'body') {
    highlightJsonLine(text, offset, builder);

    return;
  }

  if (scanned.kind === 'comment') {
    builder.add(offset + text.length - text.trimStart().length, offset + text.length, commentMark);

    return;
  }

  const entry = parseYamlEntry(text);

  if (!entry) return;
  addYamlEntryScaffold(entry, offset, builder);
  if (!entry.value) return;

  if (scanned.kind === 'entry' && scanned.key === 'body' && scanned.value !== REMOTE_BODY_BLOCK) highlightJsonLine(entry.value, offset + entry.valueStart, builder);
  else addYamlValue(entry, offset, builder, classifyGenericYamlValue(entry.key, entry.value));
}

function buildDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;

  let currentBlock: { language: string; openingLine: number } | null = null;

  const tree = syntaxTree(view.state);

  tree.iterate({
    enter: (node: { name: string; from: number; to: number }) => {
      if (node.name.includes('HyperMD-codeblock-begin')) {
        const line = doc.lineAt(node.from);
        const language = parseFenceLine(line.text)?.language;

        currentBlock = language && VAULTQUERY_LANGUAGES.has(language) ? { language, openingLine: line.number } : null;

        return;
      }

      if (node.name.includes('HyperMD-codeblock-end')) {
        const lastLine = doc.lineAt(node.from).number - 1;

        if (currentBlock && currentBlock.openingLine < lastLine) {
          const isProviderDefinitionBlock = PROVIDER_DEFINITION_LANGUAGES.has(currentBlock.language) || YAML_BLOCK_LANGUAGES.has(currentBlock.language);
          const isRemoteBlock = REMOTE_DATA_LANGUAGES.has(currentBlock.language);
          const scanRemoteLine = remoteBlockScanner();
          const first = doc.line(currentBlock.openingLine + 1).from;
          const lines = doc.sliceString(first, doc.line(lastLine).to).split('\n');
          const sections = isProviderDefinitionBlock ? [] : findQuerySections(lines, currentBlock.language);
          const sqlRanges: DecorationRange[] = [];
          let sqlRangeIndex = 0;
          let sectionIndex = 0;

          if (!isProviderDefinitionBlock) tokenizeSql(lines.slice(0, sections[0].end).join('\n'), rangeTokenSink(first, sqlRanges));

          for (let number = currentBlock.openingLine + 1; number <= lastLine; number++) {
            const line = doc.line(number);
            const content = line.text;
            const lineIndex = number - currentBlock.openingLine - 1;

            builder.add(line.from, line.from, codeBlockLineMark);

            if (line.from < line.to) {
              builder.add(line.from, line.to, noSpellcheckMark);
            }

            if (isRemoteBlock) {
              highlightRemoteLine(content, line.from, builder, scanRemoteLine(content));
              continue;
            }

            if (isProviderDefinitionBlock) {
              tokenizeYamlConfigLine(content, line.from, builder, classifyGenericYamlValue);
              continue;
            }

            while (sections[sectionIndex + 1]?.start <= lineIndex) sectionIndex++;
            const section = sections[sectionIndex];

            if (section.name === 'body') {
              while (sqlRanges[sqlRangeIndex]?.to <= line.from) sqlRangeIndex++;

              for (let index = sqlRangeIndex; index < sqlRanges.length && sqlRanges[index].from < line.to; index++) {
                const range = sqlRanges[index];

                builder.add(Math.max(line.from, range.from), Math.min(line.to, range.to), range.mark);
              }

              continue;
            }

            const bodyStart = section.start === lineIndex ? section.markerTo : 0;

            if (bodyStart) builder.add(line.from + content.length - content.trimStart().length, line.from + bodyStart, labelMark);

            if (section.name === 'template') tokenizeJavaScript(content.slice(bodyStart), line.from + bodyStart, builder);
            else tokenizeYamlConfigLine(content.slice(bodyStart), line.from + bodyStart, builder, section.name === 'config' ? classifyConfigYamlValue : classifyGenericYamlValue);
          }
        }

        currentBlock = null;

        return;
      }
    },
  });

  return builder.finish();
}

export const sqlHighlightPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    public constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState)) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  }
);

const vaultQueryEditorAttributes = Prec.highest(EditorView.editorAttributes.of({
  spellcheck: 'false',
}));

const vaultQueryContentAttributes = Prec.highest(EditorView.contentAttributes.of({
  spellcheck: 'false',
  autocorrect: 'off',
  autocapitalize: 'off',
  writingsuggestions: 'false',
  translate: 'no',
}));

export const vaultQueryEditorAttributesExtension = [
  vaultQueryEditorAttributes,
  vaultQueryContentAttributes,
];

function isInsideVaultqueryBlock(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  const doc = state.doc;

  let node: SyntaxNode | null = tree.resolveInner(pos, -1);

  while (node) {
    if (node.name.includes('HyperMD-codeblock')) {
      let searchNode: SyntaxNode | null = node;

      while (searchNode?.prevSibling) {
        searchNode = searchNode.prevSibling;

        if (searchNode.name.includes('HyperMD-codeblock-begin')) {
          return VAULTQUERY_LANGUAGES.has(parseFenceLine(doc.lineAt(searchNode.from).text)?.language ?? '');
        }

        if (searchNode.name.includes('HyperMD-codeblock-end')) {
          return false;
        }
      }
    }

    node = node.parent;
  }

  return false;
}

export const disableAutoPairInVaultquery = EditorState.transactionFilter.of((tr: Transaction) => {
  if (!tr.isUserEvent('input.type')) {
    return tr;
  }

  let hasAutoPairedAsterisk = false;
  let asteriskInsertPos = -1;

  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const insertedText = inserted.sliceString(0);

    if (insertedText === '**' && fromA === toA) {
      hasAutoPairedAsterisk = true;
      asteriskInsertPos = fromA;
    }
  });

  if (!hasAutoPairedAsterisk || asteriskInsertPos < 0) {
    return tr;
  }

  if (isInsideVaultqueryBlock(tr.startState, asteriskInsertPos)) {
    return {
      changes: { from: asteriskInsertPos, to: asteriskInsertPos, insert: '*' },
      selection: { anchor: asteriskInsertPos + 1 }
    };
  }

  return tr;
});
