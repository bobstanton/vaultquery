import type { SyntaxNode } from '@lezer/common';

const identifiers = ['name', 'title', 'id', 'label'];

function shorten(value: string): string {
  if (value.length <= 36) return value;
  const prefix = value.slice(0, 32).replace(/[\uD800-\uDBFF]$/, '');

  return prefix + (value.startsWith('"') ? '..."' : '...');
}

export function describeBranch(source: string, node: SyntaxNode): { count: string; summary: string } {
  const array = node.name === 'Array';
  const fields: { priority: number; text: string }[] = [];
  let size = 0;

  for (let child = node.firstChild?.nextSibling; child && child.to < node.to; child = child.nextSibling) {
    if (child.name === ',') continue;
    size++;
    if (array || !child.firstChild || !child.lastChild) continue;
    const value = child.lastChild;

    if (value.name === 'Array' || value.name === 'Object') continue;
    const key = source.slice(child.firstChild.from + 1, child.firstChild.to - 1);
    const rank = identifiers.indexOf(key.toLowerCase());
    const priority = rank === -1 ? identifiers.length : rank;

    if (fields.length === 3 && priority >= fields[2].priority) continue;
    fields.push({ priority, text: shorten(key) + ': ' + shorten(source.slice(value.from, value.to)) });
    fields.sort((a, b) => a.priority - b.priority);
    if (fields.length > 3) fields.pop();
  }

  if (array) return { count: '[' + size + (size === 1 ? ' item]' : ' items]'), summary: '' };
  const count = '{' + size + (size === 1 ? ' property}' : ' properties}');
  const parts = fields.map(field => field.text);

  if (parts.length && size > parts.length) parts.push('...');

  return { count, summary: parts.length ? '{' + parts.join(', ') + '}' : '' };
}
