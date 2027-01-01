import { autocompletion, completionStatus, startCompletion } from '@codemirror/autocomplete';
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { EditorState, Prec } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';
import type { VaultQueryPluginContext } from '../types/PluginContext';
import { CONFIG_CAPABLE_LANGUAGES, NATURAL_LANGUAGE_CONFIG_LANGUAGES, PROVIDER_DEFINITION_LANGUAGES, SQL_EDITOR_LANGUAGES, YAML_BLOCK_LANGUAGES } from '../Constants/EditorConstants';
import { SQL_COMPLETION_KEYWORD_PHRASES, SQL_FUNCTION_TOKENS, SQL_PHRASE_LEAD_WORDS, VAULTQUERY_FUNCTION_SIGNATURES } from '../Constants/SqlCatalog';
import { getConfigKeys, getConfigValues } from '../Constants/BlockConfigCatalog';
import { logger as rootLogger } from '../utils/logger';
import { ObsidianContextProvider } from 'placeholder-resolver/obsidian';
import { extractSqlAliasMap, sqlIdentifierAtCursor, tokenizeSqlStatement } from '../utils/SQLParsingUtils';
import { quoteIdentifier, sqliteIdentifierKey } from '../utils/SqlIdentifierUtils';
import { findQuerySections, querySectionNames } from '../utils/QueryParsingUtils';
import type { QuerySection } from '../utils/QueryParsingUtils';
import { isDataFilePath } from '../Tabular/TabularTableOwnership';
import { isAbsoluteRootPath } from '../External/ExternalRootSettings';
import { skipWhitespace } from '../utils/StringUtils';
import { markdownFences } from '../utils/MarkdownFenceUtils';
import type { ProviderDefinitionCompletionConfig, ProviderDefinitionCompletionItem } from '../Providers/TableProviderTypes';
import type { AutocompleteSchemaColumnInfo } from '../utils/AutocompleteSchemaUtils';
import type { SqlCompletionItem, SqlCompletionProvider, SqlCompletionRequest, SqlCompletionResult } from './SqlCompletionTypes';

const logger = rootLogger.scope('Completion');

interface SuggestionItem {
  label: string;
  displayLabel?: string;
  apply: string;
  detail?: string;
  type?: string;
  boost?: number;
  cursorOffset?: number;
  relation?: string;
}

interface ActiveFence {
  language: string;
  startLine: number;
  endLine: number;
}

interface SchemaCache {
  loadedAt: number;
  relations: SuggestionItem[];
  columns: SuggestionItem[];
  functions: SuggestionItem[];
  columnsByRelation: Map<string, AutocompleteSchemaColumnInfo[]>;
  propertyPlaceholders: SuggestionItem[];
}

type CompletionMode = 'yamlKey' | 'yamlValue' | 'parameterKey' | 'parameterValue' | 'sql' | 'section' | 'placeholder';
type SqlSuggestionContext = 'start' | 'afterWildcard' | 'afterRelation' | 'afterJoin' | 'relation' | 'column' | 'function' | 'generic';

interface VaultQueryCompletionContext {
  mode: CompletionMode;
  fence: ActiveFence;
  from: number;
  to: number;
  query: string;
  key?: string;
  parentKey?: string;
}

const SQL_KEYWORDS: SuggestionItem[] = SQL_COMPLETION_KEYWORD_PHRASES
  .map((label) => ({ label, apply: label, type: 'keyword' }));

function keywordItems(...labels: string[]): SuggestionItem[] {
  return labels.map((label, index) => ({ label, apply: label, type: 'keyword', boost: labels.length - index }));
}

function statementStarters(language: string): SuggestionItem[] {
  switch (language) {
    case 'vaultquery-write': return keywordItems('INSERT INTO', 'UPDATE', 'DELETE FROM', 'WITH');
    case 'vaultquery-view': return keywordItems('CREATE VIEW', 'SELECT', 'WITH');
    case 'vaultquery-trigger': return keywordItems('CREATE TRIGGER', 'SELECT', 'INSERT INTO', 'UPDATE', 'DELETE FROM');
    default: return keywordItems('SELECT', 'WITH');
  }
}

const SQL_FUNCTIONS: SuggestionItem[] = Array.from(SQL_FUNCTION_TOKENS)
  .sort((left, right) => left.localeCompare(right))
  .map((name) => name.toUpperCase())
  .map((name) => ({
    label: `${name}()`,
    apply: `${name}()`,
    type: 'function',
    cursorOffset: name.length + 1,
  }));

const PLACEHOLDER_DETAILS: Partial<Record<string, string>> = {
  path: 'Vault-relative path, including the extension',
  folder: 'Vault-relative folder with trailing /; empty at the vault root',
  title: 'Filename without extension',
  name: 'Filename including its suffix',
  extension: 'Filename extension without the dot',
  content: 'Full note text, including frontmatter',
  created: 'Creation time as a Unix timestamp in milliseconds',
  modified: 'Modification time as a Unix timestamp in milliseconds',
  size: 'Bytes',
  vault: 'Vault name',
  today: 'Current UTC date (YYYY-MM-DD)',
  now: 'Current UTC date and time (ISO 8601)',
  localToday: 'Local date (YYYY-MM-DD)',
  localNow: 'Local date and time (YYYY-MM-DDTHH:mm:ss)',
  year: 'Current year in local time',
  month: 'Current month in local time (1-12)',
  day: 'Current day of month in local time (1-31)',
  outgoingLinks: 'Unique resolved target paths as a SQL list',
  tags: 'Frontmatter tags without #, as a SQL list',
  bodyTags: 'Body tags without #, as a SQL list',
  headings: 'Heading text as a SQL list',
};

const PLACEHOLDER_VALUES: SuggestionItem[] = ObsidianContextProvider.builtInProperties.map(name => {
  if (name === 'frontmatter') return {
    label: '{this.frontmatter.<key>}', apply: '{this.frontmatter.}', cursorOffset: '{this.frontmatter.'.length,
    detail: 'Frontmatter property by original name', type: 'variable', boost: 1,
  };
  const label = `{this.${name}}`;

  return { label, apply: label, detail: PLACEHOLDER_DETAILS[name], type: 'variable', boost: 1 };
});

PLACEHOLDER_VALUES.push({
  label: '{this.<key>}',
  apply: '{this.}',
  detail: 'Current note frontmatter value',
  type: 'variable',
  boost: -1,
  cursorOffset: '{this.'.length,
});

const QUERY_SECTION_SUGGESTIONS: SuggestionItem[] = [
  { label: 'config', apply: 'config:\n', detail: 'Query display options', type: 'property' },
  { label: 'template', apply: 'template:\nreturn ``', detail: 'JavaScript that renders query results', type: 'property' },
  { label: 'queryParameters', apply: 'queryParameters:\n  - name: ', detail: 'Controls whose values substitute into the query as {parameter.name}', type: 'property' },
];

const VAULTQUERY_FUNCTIONS_BY_SCOPE: Record<'query' | 'trigger', SuggestionItem[]> = {
  query: buildVaultQueryFunctionItems('query'),
  trigger: buildVaultQueryFunctionItems('trigger'),
};

function buildVaultQueryFunctionItems(scope: 'query' | 'trigger'): SuggestionItem[] {
  return VAULTQUERY_FUNCTION_SIGNATURES
    .filter((signature) => signature.scope === scope)
    .map((signature) => ({
      label: signature.name,
      displayLabel: `${signature.name}(${signature.args.join(', ')})`,
      apply: `${signature.name}()`,
      detail: signature.detail,
      type: 'function',
      cursorOffset: signature.name.length + 1,
    }));
}

function getVaultQueryFunctionItems(language: string): SuggestionItem[] {
  return language === 'vaultquery-trigger'
    ? [...VAULTQUERY_FUNCTIONS_BY_SCOPE.trigger, ...VAULTQUERY_FUNCTIONS_BY_SCOPE.query]
    : VAULTQUERY_FUNCTIONS_BY_SCOPE.query;
}

const SCHEMA_CACHE_TTL_MS = 30_000;

function emptySchemaCache(): SchemaCache {
  return {
    loadedAt: 0,
    relations: [],
    columns: [],
    functions: [],
    columnsByRelation: new Map(),
    propertyPlaceholders: [],
  };
}

export class VaultQueryCompletionSource {
  private schemaCache: SchemaCache = emptySchemaCache();
  private schemaCachePromise: Promise<SchemaCache> | null = null;

  public constructor(private readonly plugin: VaultQueryPluginContext) {}

  public invalidateSchemaCache(): void {
    this.schemaCache = emptySchemaCache();
    this.schemaCachePromise = null;
  }

  public async source(context: CompletionContext): Promise<CompletionResult | null> {
    const completionContext = this.getCompletionContext(context.state, context.pos, context.explicit);

    if (!completionContext) {
      return null;
    }

    const items = await this.getCompletionItems(context.state, completionContext);
    const { from, to, query, mode } = completionContext;
    const options = this.filterItems(items, query).map(toCompletion);

    if (!options.length) return null;

    if (mode === 'sql') {
      const term = query.toLowerCase();

      return {
        from, to, options, filter: false,
        getMatch(option) {
          if (!term) return [];
          const start = option.label.toLowerCase().indexOf(term);

          return getDisplayLabelMatch(option, [start, start + term.length]);
        },
      };
    }

    return {
      from, to, options,
      validFor: /^[\w.{}[\]'"`/ -]*$/u,
      getMatch: getDisplayLabelMatch,
    };
  }

  public getCompletionContext(state: EditorState, pos: number, explicit: boolean): VaultQueryCompletionContext | null {
    const fence = getActiveFence(state, pos);

    if (!fence) {
      return null;
    }

    const line = state.doc.lineAt(pos);

    if (line.number >= fence.endLine) {
      return null;
    }

    if (this.isProviderDefinitionLanguage(fence.language)) {
      return getYamlCompletionContext(state, fence, pos, explicit, this);
    }

    if (NATURAL_LANGUAGE_CONFIG_LANGUAGES.has(fence.language)) {
      return this.getNaturalLanguageBlockContext(state, fence, pos, explicit);
    }

    if (YAML_BLOCK_LANGUAGES.has(fence.language)) {
      return getParameterCompletionContext(state, fence, pos, explicit);
    }

    if (CONFIG_CAPABLE_LANGUAGES.has(fence.language)) {
      return this.getVaultQueryBlockContext(state, fence, pos, explicit);
    }

    if (SQL_EDITOR_LANGUAGES.has(fence.language)) {
      return getSqlCompletionContext(state, fence, pos, explicit);
    }

    return null;
  }

  private getNaturalLanguageBlockContext(state: EditorState, fence: ActiveFence, pos: number, explicit: boolean): VaultQueryCompletionContext | null {
    const line = state.doc.lineAt(pos);
    const section = fenceSectionAt(state, fence, line.number);

    if (section.name !== 'body') {
      return isSectionBody(section, fence, line.number) ? getYamlCompletionContext(state, fence, pos, explicit, this) : null;
    }

    const linePrefix = line.text.slice(0, pos - line.from).trim();
    const isConfigCandidate = Boolean(linePrefix) && querySectionNames(fence.language).some(name => name.toLowerCase().startsWith(linePrefix.toLowerCase()));

    if (!isConfigCandidate) return null;

    return {
      mode: 'section',
      fence,
      from: line.from + (line.text.length - line.text.trimStart().length),
      to: pos,
      query: linePrefix,
    };
  }

  private getVaultQueryBlockContext(state: EditorState, fence: ActiveFence, pos: number, explicit: boolean): VaultQueryCompletionContext | null {
    const line = state.doc.lineAt(pos);
    const section = fenceSectionAt(state, fence, line.number);

    if (section.name === 'template' || (section.name !== 'body' && !isSectionBody(section, fence, line.number))) {
      return null;
    }

    if (section.name === 'queryParameters') {
      return getParameterCompletionContext(state, fence, pos, explicit);
    }

    if (section.name === 'config') {
      return getYamlCompletionContext(state, fence, pos, explicit, this);
    }

    const placeholder = toCompletionContext(state, fence, pos, getPlaceholderLineContext(lineBeforeCursor(state, pos)));

    if (placeholder) {
      return placeholder;
    }

    const trimmed = line.text.trim();
    const linePrefix = line.text.slice(0, pos - line.from).trim();

    const typedSectionPrefix = Boolean(linePrefix)
      && querySectionNames(fence.language).some(name => name.toLowerCase().startsWith(linePrefix.toLowerCase()));

    const isSectionCandidate = typedSectionPrefix
      || (!trimmed && !isInsideUnterminatedStatement(state, fence, line.number));

    if (isSectionCandidate) {
      return {
        mode: 'section',
        fence,
        from: line.from + (line.text.length - line.text.trimStart().length),
        to: pos,
        query: linePrefix,
      };
    }

    return getSqlCompletionContext(state, fence, pos, explicit);
  }

  public async getCompletionItems(state: EditorState, context: VaultQueryCompletionContext): Promise<SuggestionItem[]> {
    switch (context.mode) {
      case 'yamlKey':
        return this.getYamlKeys(context.fence.language, context.parentKey);
      case 'yamlValue':
        return this.getYamlValues(context.fence.language, context.key ?? '');
      case 'parameterKey':
        return this.getParameterKeys();
      case 'parameterValue':
        return this.getParameterValues(context.key ?? '');
      case 'section':
        return QUERY_SECTION_SUGGESTIONS.filter((item) => querySectionNames(context.fence.language).some(name => name === item.label));
      case 'placeholder':
        return this.getPlaceholderSuggestions(context.query);
      case 'sql':
        return this.getSqlSuggestions(state, context);
      default:
        return [];
    }
  }

  private getYamlKeys(language: string, parentKey?: string): SuggestionItem[] {
    const providerCompletions = this.getProviderDefinitionCompletions(language);

    if (providerCompletions) {
      const nested = providerCompletions.nestedKeys;
      const keys = parentKey !== undefined && nested && Object.prototype.hasOwnProperty.call(nested, parentKey) ? nested[parentKey] : providerCompletions.keys;

      return keys.map(item => toSuggestionItem(item, 'key'));
    }

    if (parentKey && /^(fields|defaults)$/i.test(parentKey)) return [];

    return getConfigKeys(language).map((definition) => ({
      label: definition.key,
      apply: `${definition.key}: `,
      detail: definition.detail,
      type: 'property',
    }));
  }

  private getParameterKeys(): SuggestionItem[] {
    return (this.plugin.api?.parameters.keys() ?? []).map(info => ({ label: info.key, apply: info.apply ?? `${info.key}: `, detail: info.description, type: 'property' }));
  }

  private getParameterValues(key: string): SuggestionItem[] {
    const info = this.plugin.api?.parameters.keys().find(candidate => candidate.key === key);

    return [
      ...(info?.choices ?? []).map(value => ({ label: value, apply: value, detail: info?.choiceDetails?.[value], type: 'enum' })),
      ...(info?.examples ?? []).map(value => ({ label: value, apply: value, detail: info?.choiceDetails?.[value] ?? info?.description, type: 'text' })),
    ];
  }

  private getYamlValues(language: string, key: string): SuggestionItem[] {
    const providerValues = this.getProviderValues(language, key);

    if (providerValues) {
      return providerValues.map(item => toSuggestionItem(item, 'value'));
    }

    return getConfigValues(language, key).map(item => toSuggestionItem(item, 'value'));
  }

  private async getPlaceholderSuggestions(query: string): Promise<SuggestionItem[]> {
    const schema = await this.getSchemaCache();

    if (query.startsWith('{this.frontmatter.')) {
      return schema.propertyPlaceholders.map(item => {
        const label = item.label.replace('{this.', '{this.frontmatter.');

        return { ...item, label, apply: label };
      });
    }

    return dedupeItems([...PLACEHOLDER_VALUES, ...schema.propertyPlaceholders]);
  }

  public async completeSql(request: SqlCompletionRequest): Promise<SqlCompletionResult | null> {
    const cursor = Math.max(0, Math.min(request.cursor, request.sql.length));
    const lineStart = cursor === 0 ? 0 : request.sql.lastIndexOf('\n', cursor - 1) + 1;
    const context = getSqlLineContext(request.sql.slice(0, cursor), cursor === 0 || Boolean(request.explicit));

    if (!context) {
      return null;
    }

    const suggestions = context.mode === 'placeholder'
      ? await this.getPlaceholderSuggestions(context.query)
      : await this.getSqlSuggestionsForText(request.sql, request.sql.slice(0, cursor), request.scope === 'trigger' ? 'vaultquery-trigger' : 'vaultquery');

    const items = this.filterItems(suggestions, context.query).map(({ relation: _relation, ...item }): SqlCompletionItem => item);

    return items.length > 0 ? { from: lineStart + context.start, to: cursor, items } : null;
  }

  private getSqlSuggestions(state: EditorState, context: VaultQueryCompletionContext): Promise<SuggestionItem[]> {
    return this.getSqlSuggestionsForText(collectFenceSql(state, context.fence), getSqlPrefixForCursor(state, context.fence, context.to), context.fence.language);
  }

  private async getSqlSuggestionsForText(sqlSource: string, beforeCursor: string, language: string): Promise<SuggestionItem[]> {
    const sqlContext = getSqlSuggestionContext(beforeCursor);

    if (sqlContext === 'start') return statementStarters(language);
    if (sqlContext === 'afterWildcard') return keywordItems('FROM');

    if (sqlContext === 'afterRelation' || sqlContext === 'afterJoin') {
      const clauses = ['WHERE', 'JOIN', 'LEFT JOIN', 'INNER JOIN', 'CROSS JOIN', 'GROUP BY', 'ORDER BY', 'LIMIT', 'AS', 'UNION', 'UNION ALL'];

      if (sqlContext === 'afterJoin') clauses.unshift('ON', 'USING');

      return keywordItems(...clauses);
    }

    const identifier = sqlIdentifierAtCursor(beforeCursor);
    const databases = this.plugin.api?.getDatabases?.() ?? [];
    const aliasMap = extractSqlAliasMap(currentStatement(sqlSource, beforeCursor.length), true);

    for (const database of databases) {
      const alias = sqliteIdentifierKey(database.id);

      if (database.state === 'pending' && (sqliteIdentifierKey(identifier?.qualifier ?? '') === alias
        || [...aliasMap.values()].some(value => sqliteIdentifierKey(value).startsWith(alias + '.')))) {
        await this.plugin.api?.getDatabaseSchema(database.id).catch(() => undefined);
        this.invalidateSchemaCache();
      }
    }

    const schema = await this.getSchemaCache();

    if (sqlContext === 'relation') {
      const quoted = identifier && ['"', '`', '['].includes(beforeCursor[identifier.start]);

      const items = quoted ? schema.relations : schema.relations.filter(item => !isAbsoluteRootPath(item.label));

      if (!identifier?.qualifier && databases.length) return [...items, ...databases.map(database => ({
        label: database.id + '.', apply: database.id + '.', detail: database.path, type: 'namespace',
      }))];

      return items;
    }

    if (identifier?.qualifier) {
      const { qualifier, qualifierSql } = identifier;
      const relation = aliasMap.get(sqliteIdentifierKey(qualifier)) ?? qualifier;
      const fields = schema.columnsByRelation.get(sqliteIdentifierKey(relation)) ?? [];

      return fields.map(column => ({
        label: `${qualifier}.${column.name}`,
        apply: `${qualifierSql}.${column.database || isDataFilePath(column.relation) ? quoteIdentifier(column.name) : column.name}`,
        detail: columnDetail(column, true),
        type: 'field',
      }));
    }

    const primaryColumns = getPrimaryColumnsForContext(aliasMap, schema);
    const columns = primaryColumns.length ? boost(primaryColumns, 2) : boost(schema.columns, 1);
    const functions = [...getVaultQueryFunctionItems(language), ...schema.functions];
    const projection = /\bselect\s+$/iu.test(beforeCursor) ? keywordItems('*', 'DISTINCT') : [];

    return dedupeItems([...projection, ...columns, ...(sqlContext === 'function' ? boost(functions, 2) : functions), ...boost(SQL_KEYWORDS, -1)]);
  }

  private async getSchemaCache(): Promise<SchemaCache> {
    if (this.schemaCache.relations.length > 0 && (Date.now() - this.schemaCache.loadedAt) < SCHEMA_CACHE_TTL_MS) {
      return this.schemaCache;
    }

    if (this.schemaCachePromise) {
      return this.schemaCachePromise;
    }

    this.schemaCachePromise = this.loadSchemaCache();

    try {
      this.schemaCache = await this.schemaCachePromise;

      return this.schemaCache;
    }
    finally {
      this.schemaCachePromise = null;
    }
  }

  private async loadSchemaCache(): Promise<SchemaCache> {
    if (!this.plugin.api) {
      return this.schemaCache;
    }

    try {
      const schema = await this.plugin.api.getAutocompleteSchema();

      const relations = schema.relations.map((row) => ({
        label: row.name,
        apply: row.database ? quoteIdentifier(row.database) + '.' + quoteIdentifier(row.name.slice(row.database.length + 1))
          : isDataFilePath(row.name) ? quoteIdentifier(row.name) : row.name,
        detail: row.description,
        type: row.type,
        boost: isDataFilePath(row.name) ? -1 : 1,
      }));

      relations.sort((a, b) => b.boost - a.boost);

      const functions = dedupeItems([
        ...SQL_FUNCTIONS,
        ...schema.functions.map((name) => ({
          label: `${name}()`,
          apply: `${name}()`,
          detail: 'User-defined',
          type: 'function',
          cursorOffset: name.length + 1,
        })),
      ]);

      const columnsByRelation = buildColumnsByRelation(schema.columns);
      const columns = schema.columns.filter(column => !isDataFilePath(column.relation)).map(columnItem);

      return {
        loadedAt: Date.now(),
        relations,
        columns,
        functions,
        columnsByRelation,
        propertyPlaceholders: await this.loadPropertyPlaceholders(relations),
      };
    }
    catch (error) {
      logger.error('Failed to load schema suggestions', error);

      return this.schemaCache;
    }
  }

  private async loadPropertyPlaceholders(relations: SuggestionItem[]): Promise<SuggestionItem[]> {
    if (!this.plugin.api || !relations.some((relation) => relation.label === 'properties')) {
      return [];
    }

    try {
      const rows = await this.plugin.api.query(
        `SELECT DISTINCT key FROM properties ORDER BY key`
      );

      return rows
        .map((row) => row.key)
        .filter((key): key is string => typeof key === 'string' && /^[\w-]+$/u.test(key))
        .map((key) => ({
          label: `{this.${key}}`,
          apply: `{this.${key}}`,
          detail: 'Frontmatter',
          type: 'variable',
        }));
    }
    catch (error) {
      logger.debug('Frontmatter placeholder suggestions unavailable', error);

      return [];
    }
  }

  private isProviderDefinitionLanguage(language: string): boolean {
    return PROVIDER_DEFINITION_LANGUAGES.has(language);
  }

  public isKnownConfigContext(language: string): boolean {
    return this.isProviderDefinitionLanguage(language)
      || CONFIG_CAPABLE_LANGUAGES.has(language)
      || NATURAL_LANGUAGE_CONFIG_LANGUAGES.has(language);
  }

  public isMultiValueProviderKey(language: string, key: string): boolean {
    const normalizedKey = key.toLowerCase();

    return this.getProviderDefinitionCompletions(language)?.multiValueKeys
      ?.some((candidate) => candidate.toLowerCase() === normalizedKey) ?? false;
  }

  public hasYamlValueSuggestions(language: string, key: string): boolean {
    return Boolean(this.getProviderValues(language, key)?.length) || getConfigValues(language, key).length > 0;
  }

  private getProviderValues(language: string, key: string) {
    const values = this.getProviderDefinitionCompletions(language)?.values;

    if (!values) return undefined;
    const normalized = key.toLowerCase();

    if (Object.prototype.hasOwnProperty.call(values, normalized)) return values[normalized];
    const match = Object.keys(values).find(candidate => candidate.toLowerCase() === normalized);

    return match === undefined ? undefined : values[match];
  }

  private getProviderDefinitionCompletions(language: string): ProviderDefinitionCompletionConfig | null {
    return this.plugin.api?.getProviderDefinitionCompletions(language) ?? null;
  }

  private filterItems(items: SuggestionItem[], query: string): SuggestionItem[] {
    const normalizedQuery = query.toLowerCase();

    if (!normalizedQuery) {
      return items;
    }

    const prefixes: SuggestionItem[] = [];
    const substrings: SuggestionItem[] = [];

    for (const item of items) {
      const index = item.label.toLowerCase().indexOf(normalizedQuery);

      if (index === 0) prefixes.push(item);
      else if (index > 0) substrings.push(item);
    }

    return prefixes.concat(substrings);
  }
}

export function getActiveFence(state: EditorState, pos: number): ActiveFence | null {
  const { doc } = state;

  for (const { language, start, bodyStart, bodyEnd, end } of markdownFences(doc.toString(), true)) {
    if (bodyStart >= pos) break;
    if (bodyEnd < pos) continue;
    if (!language) return null;

    return { language, startLine: doc.lineAt(start).number, endLine: end === undefined ? doc.lines + 1 : doc.lineAt(bodyEnd).number };
  }

  return null;
}

function getYamlCompletionContext(state: EditorState, fence: ActiveFence, pos: number, explicit: boolean, provider: VaultQueryCompletionSource): VaultQueryCompletionContext | null {
  const line = state.doc.lineAt(pos);
  const cursorCh = pos - line.from;
  const beforeCursor = line.text.slice(0, cursorCh);

  const listItem = getYamlListItemContext(state, fence, pos, provider);

  if (listItem) {
    return listItem;
  }

  const keyMatch = line.text.match(/^(\s*)([A-Za-z][\w-]*)?\s*(?::\s*(.*))?$/u);

  if (!keyMatch) {
    return null;
  }

  const [, indent = '', rawKey = ''] = keyMatch;
  const colonIndex = line.text.indexOf(':');

  if (colonIndex === -1 || cursorCh <= colonIndex) {
    const keyStartCh = indent.length;
    const query = beforeCursor.slice(keyStartCh).trim();

    if (!query && !explicit && !provider.isKnownConfigContext(fence.language)) {
      return null;
    }

    const parentKey = indent ? getEnclosingYamlKey(state, fence, line.number, indent.length) ?? undefined : undefined;

    return {
      mode: 'yamlKey',
      fence,
      from: line.from + keyStartCh,
      to: pos,
      query,
      parentKey,
    };
  }

  const key = rawKey.trim();

  if (!key) {
    return null;
  }

  const valueStartCh = colonIndex + 1;

  const segmentStartCh = provider.isMultiValueProviderKey(fence.language, key) && beforeCursor.lastIndexOf(',') >= valueStartCh
    ? beforeCursor.lastIndexOf(',') + 1
    : valueStartCh;

  const triggerStartCh = skipWhitespace(line.text, segmentStartCh);
  const query = beforeCursor.slice(triggerStartCh).trim();

  if (!query && !provider.hasYamlValueSuggestions(fence.language, key)) {
    return null;
  }

  return {
    mode: 'yamlValue',
    fence,
    from: line.from + triggerStartCh,
    to: pos,
    query,
    key,
  };
}

function getYamlListItemContext(state: EditorState, fence: ActiveFence, pos: number, provider: VaultQueryCompletionSource): VaultQueryCompletionContext | null {
  if (!PROVIDER_DEFINITION_LANGUAGES.has(fence.language)) {
    return null;
  }

  const line = state.doc.lineAt(pos);
  const listMatch = line.text.match(/^(\s*)-(\s*)/u);

  if (!listMatch) {
    return null;
  }

  const [, indent = '', spacing = ''] = listMatch;
  const valueStartCh = indent.length + 1 + spacing.length;
  const cursorCh = pos - line.from;

  if (cursorCh < valueStartCh) {
    return null;
  }

  const parentKey = getEnclosingYamlKey(state, fence, line.number, indent.length);

  if (!parentKey) {
    return null;
  }

  const query = line.text.slice(valueStartCh, cursorCh).trim();

  if (!query && !provider.hasYamlValueSuggestions(fence.language, parentKey)) {
    return null;
  }

  return {
    mode: 'yamlValue',
    fence,
    from: line.from + valueStartCh,
    to: pos,
    query,
    key: parentKey,
  };
}

function getEnclosingYamlKey(state: EditorState, fence: ActiveFence, lineNumber: number, indent: number): string | null {
  for (let current = lineNumber - 1; current > fence.startLine; current--) {
    const text = state.doc.line(current).text;
    const trimmed = text.trim();

    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if ((text.match(/^\s*/u)?.[0].length ?? 0) >= indent) {
      continue;
    }

    return trimmed.match(/^([A-Za-z][\w-]*)\s*:/u)?.[1] ?? null;
  }

  return null;
}

interface SqlLineContext {
  mode: 'sql' | 'placeholder';
  start: number;
  query: string;
}

function getPlaceholderLineContext(beforeCursor: string): SqlLineContext | null {
  const braceIndex = beforeCursor.lastIndexOf('{');

  if (braceIndex === -1 || beforeCursor.lastIndexOf('}') > braceIndex || /\s/u.test(beforeCursor.slice(braceIndex))) {
    return null;
  }

  return { mode: 'placeholder', start: braceIndex, query: beforeCursor.slice(braceIndex).trim() };
}

function toCompletionContext(state: EditorState, fence: ActiveFence, pos: number, context: SqlLineContext | null): VaultQueryCompletionContext | null {
  return context && { mode: context.mode, fence, from: state.doc.lineAt(pos).from + context.start, to: pos, query: context.query };
}

function lineBeforeCursor(state: EditorState, pos: number): string {
  const line = state.doc.lineAt(pos);

  return line.text.slice(0, pos - line.from);
}

function getSqlCompletionContext(state: EditorState, fence: ActiveFence, pos: number, explicit: boolean): VaultQueryCompletionContext | null {
  return toCompletionContext(state, fence, pos, getSqlLineContext(getSqlPrefixForCursor(state, fence, pos), explicit));
}

function getSqlLineContext(sqlBeforeCursor: string, explicit: boolean): SqlLineContext | null {
  const beforeCursor = sqlBeforeCursor.slice(sqlBeforeCursor.lastIndexOf('\n') + 1);
  const placeholder = getPlaceholderLineContext(beforeCursor);

  if (placeholder) {
    return placeholder;
  }

  const identifier = sqlIdentifierAtCursor(beforeCursor);

  if (isInsideQuotedString(sqlBeforeCursor) && !identifier) {
    return null;
  }

  const tokenStart = findSqlCompletionStart(beforeCursor);
  const query = identifier?.query ?? beforeCursor.slice(tokenStart).trim();

  if (!query && !explicit) {
    const lastChar = beforeCursor[beforeCursor.length - 1] ?? '';

    if (lastChar !== '.' && !/\s|,|\(/u.test(lastChar)) {
      return null;
    }
  }

  return { mode: 'sql', start: tokenStart, query };
}

function getSqlPrefixForCursor(state: EditorState, fence: ActiveFence, pos: number): string {
  const line = state.doc.lineAt(pos);

  return collectFenceSql(state, fence, { lineNumber: line.number, endCh: pos - line.from });
}

function findPhraseLeadWordStart(text: string): number | null {
  if (!text.endsWith(' ') || text.endsWith('  ')) {
    return null;
  }

  const wordMatch = text.slice(0, -1).match(/([A-Za-z]+)$/u);

  if (!wordMatch) {
    return null;
  }

  return SQL_PHRASE_LEAD_WORDS.has(wordMatch[1].toLowerCase())
    ? text.length - 1 - wordMatch[1].length
    : null;
}

export function findSqlCompletionStart(text: string): number {
  const identifier = sqlIdentifierAtCursor(text);

  if (identifier) return identifier.start;

  if (text.length === 0) {
    return 0;
  }

  const lastChar = text[text.length - 1];

  if (/\s|,|\(/u.test(lastChar)) {
    return findPhraseLeadWordStart(text) ?? text.length;
  }

  let index = text.length;

  while (index > 0) {
    const char = text[index - 1];

    if (/[A-Za-z0-9_.]/u.test(char)) {
      index--;
      continue;
    }

    if (char === '"' || char === '`' || char === '[') {
      index--;
    }

    break;
  }

  return index;
}

function currentStatement(sql: string, cursor: number): string {
  let start = 0;

  for (const token of tokenizeSqlStatement(sql)) {
    if (token.value !== ';') continue;
    if (token.start >= cursor) return sql.slice(start, token.start);
    start = token.end;
  }

  return sql.slice(start);
}

export function getSqlSuggestionContext(beforeCursor: string): SqlSuggestionContext {
  const tokens = tokenizeSqlStatement(beforeCursor);
  let end = tokens.length - 1;
  const last = tokens[end];

  if (last?.kind === 'word' && last.end === beforeCursor.length) end--;
  const previous = tokens[end];

  if (!previous || previous.value === ';') return 'start';

  if (previous.value === ',' && ['FROM', 'JOIN'].includes(tokens[end - 2]?.value)) return 'relation';

  if (previous.value === '*') {
    let index = end - 1;

    if (tokens[index]?.value === '.') index -= 2;
    if (['ALL', 'DISTINCT'].includes(tokens[index]?.value)) index--;
    if (['SELECT', ','].includes(tokens[index]?.value)) return 'afterWildcard';
  }

  if (previous.kind === 'word' && ['FROM', 'JOIN', 'UPDATE', 'INTO', 'TABLE', 'VIEW'].includes(previous.value)) return 'relation';

  if (previous.end < beforeCursor.length && (previous.kind === 'word' || previous.kind === 'identifier')
    && !['WHERE', 'ON', 'SET', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'BY', 'AS', 'AND', 'OR'].includes(previous.value)) {
    let index = end - 1;

    if (tokens[index]?.value === 'AS') index--;
    if (tokens[index]?.kind === 'identifier' || (tokens[index]?.kind === 'word' && !['FROM', 'JOIN'].includes(tokens[index].value))) index--;
    if (tokens[index]?.value === 'FROM') return 'afterRelation';
    if (tokens[index]?.value === 'JOIN') return 'afterJoin';
  }

  const identifier = sqlIdentifierAtCursor(beforeCursor);

  if (identifier && /\b(from|join|update|into|table|view)\s*$/iu.test(beforeCursor.slice(0, identifier.start))) return 'relation';

  if (/\b(from|join|update|into|table|view)\s+["`[\w.]*$/iu.test(beforeCursor)) {
    return 'relation';
  }

  if (previous.value === '(' && tokens[end - 1]?.kind === 'word') {
    return 'function';
  }

  if (/\b(select|where|and|or|on|group by|order by|having|set)\s+["`[\w.,\s]*$/iu.test(beforeCursor)) {
    return 'column';
  }

  return 'generic';
}

function fenceSections(state: EditorState, fence: ActiveFence): { lines: string[]; sections: QuerySection[] } {
  const lines: string[] = [];

  for (let lineNumber = fence.startLine + 1; lineNumber < fence.endLine; lineNumber++) {
    lines.push(state.doc.line(lineNumber).text);
  }

  return { lines, sections: findQuerySections(lines, fence.language) };
}

function fenceSectionAt(state: EditorState, fence: ActiveFence, lineNumber: number): QuerySection {
  const index = lineNumber - fence.startLine - 1;

  const { sections } = fenceSections(state, fence);

  for (let i = sections.length - 1; i > 0; i--) if (sections[i].start <= index) return sections[i];

  return sections[0];
}

function isSectionBody(section: QuerySection, fence: ActiveFence, lineNumber: number): boolean {
  return section.start !== lineNumber - fence.startLine - 1;
}

function collectFenceSql(state: EditorState, fence: ActiveFence, cursor?: { lineNumber: number; endCh: number }): string {
  const { lines, sections } = fenceSections(state, fence);
  const sql = lines.slice(0, sections[0].end).join('\n');

  if (!cursor) {
    return sql;
  }

  return sql.slice(0, [...lines.slice(0, cursor.lineNumber - fence.startLine - 1), ''].join('\n').length + cursor.endCh);
}

function columnItem(column: AutocompleteSchemaColumnInfo): SuggestionItem {
  return {
    label: column.name,
    apply: column.database || isDataFilePath(column.relation) ? quoteIdentifier(column.name) : column.name,
    detail: columnDetail(column, true),
    relation: column.relation,
    type: 'field',
  };
}

function getPrimaryColumnsForContext(aliasMap: Map<string, string>, schema: SchemaCache): SuggestionItem[] {
  const relations = new Set(Array.from(aliasMap.values(), sqliteIdentifierKey));
  const items: SuggestionItem[] = [];

  for (const relation of relations) {
    const fields = schema.columnsByRelation.get(relation) ?? [];

    for (const column of fields) {
      items.push(columnItem(column));
      if (column.database || isDataFilePath(column.relation)) continue;
      const label = `${column.relation}.${column.name}`;

      items.push({ label, apply: label, detail: columnDetail(column), type: 'field' });
    }
  }

  return items;
}

function columnDetail(column: AutocompleteSchemaColumnInfo, includeRelation = false): string | undefined {
  const access = column.write === 'insert-update' ? 'INSERT, UPDATE' : column.write === 'insert' ? 'INSERT only' : column.write === 'read-only' ? 'read-only' : '';
  const detail = [column.type, column.description, access].filter(Boolean).join('; ');

  return includeRelation ? `${column.relation}${detail ? `: ${detail}` : ''}` : detail || undefined;
}

function buildColumnsByRelation(columns: AutocompleteSchemaColumnInfo[]): Map<string, AutocompleteSchemaColumnInfo[]> {
  const map = new Map<string, AutocompleteSchemaColumnInfo[]>();

  for (const column of columns) {
    const relation = sqliteIdentifierKey(column.relation);
    const items = map.get(relation) ?? [];

    items.push(column);
    map.set(relation, items);
  }

  return map;
}

function isInsideUnterminatedStatement(state: EditorState, fence: ActiveFence, lineNumber: number): boolean {
  for (let current = lineNumber - 1; current > fence.startLine; current--) {
    const trimmed = state.doc.line(current).text.trim();

    if (!trimmed || trimmed.startsWith('```')) {
      continue;
    }

    return !trimmed.endsWith(';');
  }

  return false;
}

function getParameterCompletionContext(state: EditorState, fence: ActiveFence, pos: number, explicit: boolean): VaultQueryCompletionContext | null {
  const line = state.doc.lineAt(pos);
  const match = /^(\s+(?:-\s+)?|-\s+)([A-Za-z][\w-]*)?(?:\s*:\s*(.*))?$/u.exec(line.text.slice(0, pos - line.from));

  if (!match) return null;
  const [, prefix, key = '', value] = match;

  if (value === undefined) {
    if (!key && !explicit) return null;

    return { mode: 'parameterKey', fence, from: line.from + prefix.length, to: pos, query: key };
  }

  return { mode: 'parameterValue', fence, from: pos - value.length, to: pos, query: value, key };
}

export function isInsideQuotedString(text: string): boolean {
  return tokenizeSqlStatement(`${text} `).some(token => (token.kind === 'literal' || token.kind === 'identifier') && token.start < text.length && token.end > text.length);
}

function boost(items: SuggestionItem[], value: number): SuggestionItem[] {
  return items.map((item) => ({ ...item, boost: value }));
}

function dedupeItems(items: SuggestionItem[]): SuggestionItem[] {
  const seen = new Set<string>();
  const deduped: SuggestionItem[] = [];

  for (const item of items) {
    const key = `${item.label}::${item.displayLabel ?? ''}::${item.apply}::${item.relation ?? ''}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    deduped.push(item);
  }

  return deduped;
}

function getDisplayLabelMatch(completion: Completion, matched?: readonly number[]): readonly number[] {
  const displayLabel = completion.displayLabel;

  if (!matched || (displayLabel && !displayLabel.startsWith(completion.label))) {
    return [];
  }

  return matched;
}

function toCompletion(item: SuggestionItem): Completion {
  const { apply, cursorOffset } = item;

  return {
    label: item.label,
    displayLabel: item.displayLabel,
    apply: cursorOffset === undefined
      ? apply
      : (view, _completion, from, to) => {
        view.dispatch({
          changes: { from, to, insert: apply },
          selection: { anchor: from + cursorOffset },
          userEvent: 'input.complete',
        });
      },
    detail: item.detail,
    type: item.type,
    boost: item.boost,
  };
}

function toSuggestionItem(item: ProviderDefinitionCompletionItem & { displayLabel?: string }, kind: 'key' | 'value'): SuggestionItem {
  return {
    label: item.label,
    displayLabel: item.displayLabel,
    apply: item.apply ?? (kind === 'key' ? `${item.label}: ` : item.label),
    detail: item.detail,
    type: item.type ?? (kind === 'key' ? 'property' : 'enum'),
  };
}

function shouldStartCompletionAfterUpdate(update: ViewUpdate, provider: VaultQueryCompletionSource): boolean {
  if (!update.docChanged || completionStatus(update.state) !== null) {
    return false;
  }

  const selection = update.state.selection;

  if (selection.ranges.length !== 1 || !selection.main.empty) {
    return false;
  }

  const context = provider.getCompletionContext(update.state, selection.main.head, false);

  return Boolean(context && context.query === '' && (context.mode === 'yamlKey' || context.mode === 'yamlValue' || context.mode === 'sql'));
}

function completionStarter(provider: VaultQueryCompletionSource): Extension {
  return ViewPlugin.fromClass(class {
    private pendingStart: number | null = null;

    update(update: ViewUpdate): void {
      if (!shouldStartCompletionAfterUpdate(update, provider)) {
        return;
      }

      if (this.pendingStart !== null) {
        window.clearTimeout(this.pendingStart);
      }

      this.pendingStart = window.setTimeout(() => {
        this.pendingStart = null;

        if (completionStatus(update.view.state) === null) {
          startCompletion(update.view);
        }
      }, 0);
    }

    destroy(): void {
      if (this.pendingStart !== null) {
        window.clearTimeout(this.pendingStart);
      }
    }
  });
}

export function createVaultQueryCompletionExtension(plugin: VaultQueryPluginContext): { extension: Extension; invalidateSchemaCache: () => void; completeSql: SqlCompletionProvider } {
  const provider = new VaultQueryCompletionSource(plugin);
  const source = (context: CompletionContext): Promise<CompletionResult | null> => provider.source(context);

  return {
    extension: [
      autocompletion({ tooltipClass: () => 'vaultquery-completions' }),
      EditorState.languageData.of(() => [{ autocomplete: source }]),
      Prec.lowest(completionStarter(provider)),
    ],
    invalidateSchemaCache: () => provider.invalidateSchemaCache(),
    completeSql: (request) => provider.completeSql(request),
  };
}
