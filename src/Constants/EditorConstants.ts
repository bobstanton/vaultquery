import { REMOTE_DATA_LANGUAGES } from './RemoteDataLanguages';

export const VAULTQUERY_LANGUAGES = new Set([
  ...REMOTE_DATA_LANGUAGES,
  'vaultquery',
  'vaultquery-write',
  'vaultquery-schema',
  'vaultquery-chart',
  'vaultquery-calendar',
  'vaultquery-help',
  'vaultquery-markdown',
  'vaultquery-markdown-help',
  'vaultquery-view',
  'vaultquery-function',
  'vaultquery-trigger',
  'vaultquery-parameters',
]);

export const YAML_BLOCK_LANGUAGES = new Set(['vaultquery-parameters']);

export const PROVIDER_DEFINITION_LANGUAGES = new Set(REMOTE_DATA_LANGUAGES);

export function registerProviderDefinitionLanguage(language: string): void {
  const normalized = language.trim();

  if (!normalized) {
    return;
  }

  VAULTQUERY_LANGUAGES.add(normalized);
  PROVIDER_DEFINITION_LANGUAGES.add(normalized);
}

export type QuerySectionName = 'template' | 'config' | 'queryParameters';

interface QueryBlockLayout {
  sqlBody: boolean;
  sections: readonly QuerySectionName[];
}

export const QUERY_BLOCK_LAYOUTS: Partial<Record<string, QueryBlockLayout>> = {
  vaultquery: { sqlBody: true, sections: ['template', 'config', 'queryParameters'] },
  'vaultquery-chart': { sqlBody: true, sections: ['config', 'queryParameters'] },
  'vaultquery-markdown': { sqlBody: true, sections: ['config', 'queryParameters'] },
  'vaultquery-calendar': { sqlBody: true, sections: ['config', 'queryParameters'] },
  'vaultquery-write': { sqlBody: true, sections: ['queryParameters'] },
  'vaultquery-nl': { sqlBody: false, sections: ['config'] },
};

const layoutLanguages = (sqlBody: boolean) => new Set(Object.keys(QUERY_BLOCK_LAYOUTS).filter(language => QUERY_BLOCK_LAYOUTS[language]?.sqlBody === sqlBody));

export const CONFIG_CAPABLE_LANGUAGES = layoutLanguages(true);

export const NATURAL_LANGUAGE_CONFIG_LANGUAGES = layoutLanguages(false);

export const SQL_EDITOR_LANGUAGES = new Set([
  ...CONFIG_CAPABLE_LANGUAGES,
  'vaultquery-write',
  'vaultquery-view',
  'vaultquery-trigger',
]);
