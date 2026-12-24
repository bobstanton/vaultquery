import { VAULTQUERY_FUNCTION_SIGNATURES, SQL_FUNCTION_TOKENS, SQL_KEYWORD_TOKENS, SQL_TYPE_TOKENS } from '../Constants/SqlCatalog';
import { tokenizeSqlStatement } from '../utils/SQLParsingUtils';

export type SqlHighlightKind = 'comment' | 'string' | 'number' | 'keyword' | 'function' | 'type' | 'name' | 'operator';

export interface SqlHighlightToken {
  readonly from: number;
  readonly to: number;
  readonly kind: SqlHighlightKind;
}

const QUERY_FUNCTIONS = new Set(VAULTQUERY_FUNCTION_SIGNATURES.map(signature => signature.name));
const SQL_OPERATORS = new Set(['=', '<>', '!=', '<', '>', '<=', '>=', '||', '+', '-', '*', '/', '%']);

function wordKind(word: string): SqlHighlightKind {
  const lowerWord = word.toLowerCase();

  if (SQL_KEYWORD_TOKENS.has(lowerWord)) return 'keyword';
  if (SQL_FUNCTION_TOKENS.has(lowerWord) || QUERY_FUNCTIONS.has(lowerWord)) return 'function';
  if (SQL_TYPE_TOKENS.has(lowerWord)) return 'type';

  return 'name';
}

export function highlightSql(sql: string): SqlHighlightToken[] {
  const tokens = tokenizeSqlStatement(sql, true);
  const highlighted: SqlHighlightToken[] = [];

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];

    switch (token.kind) {
      case 'comment': highlighted.push({ from: token.start, to: token.end, kind: 'comment' }); break;
      case 'literal':
      case 'blob':
      case 'placeholder': highlighted.push({ from: token.start, to: token.end, kind: 'string' }); break;
      case 'identifier':
      case 'parameter': highlighted.push({ from: token.start, to: token.end, kind: 'name' }); break;
      case 'number': highlighted.push({ from: token.start, to: token.end, kind: 'number' }); break;
      case 'word': highlighted.push({ from: token.start, to: token.end, kind: wordKind(token.value) }); break;
      case 'punctuation': {
        const next = tokens[index + 1];

        if (next?.start === token.end && SQL_OPERATORS.has(token.value + next.value)) {
          highlighted.push({ from: token.start, to: next.end, kind: 'operator' });
          index++;
        }
        else if (SQL_OPERATORS.has(token.value)) highlighted.push({ from: token.start, to: token.end, kind: 'operator' });
        break;
      }
    }
  }

  return highlighted;
}
