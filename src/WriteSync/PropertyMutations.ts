import { isRecord } from '../utils/TypeGuards';
import { toFrontmatterValue } from '../utils/FrontmatterValueParser';
import type { ObsidianEditIntent } from './ObsidianEditIntent';
import { FilePreviewStaleError } from './FileWriteTypes';

export type PropertyMutation = Extract<ObsidianEditIntent, { type: 'setProperty' | 'deleteProperty' | 'editFrontmatterTags' }>;

export function propertyLocation(root: Record<string, unknown>, key: string, create = false) {
  let parent = root;
  const parts = key.split('.');
  const owns = (name: string) => Object.prototype.hasOwnProperty.call(parent, name);

  while (parts.length > 1) {
    const literal = parts.join('.');
    const name = parts.shift()!;

    if (owns(literal)) {
      if (owns(name) && isRecord(parent[name])) throw new Error('Ambiguous property: ' + key);

      return { parent, name: literal, value: parent[literal] };
    }

    if (!name || name === '__proto__') throw new Error('Invalid property key.');
    if (!owns(name) && create) parent[name] = {};
    const child = owns(name) ? parent[name] : undefined;

    if (!isRecord(child)) throw new Error('Missing property group: ' + name);
    parent = child;
  }

  const name = parts[0];

  if (!name || name === '__proto__') throw new Error('Invalid property key.');

  return { parent, name, value: owns(name) ? parent[name] : undefined };
}

export function applyPropertyMutations(frontmatter: Record<string, unknown>, intents: readonly PropertyMutation[]): void {
  const removed = new Map<unknown[], Set<number>>();

  for (const intent of intents) {
    if (intent.type !== 'editFrontmatterTags') {
      const { parent, name, value } = propertyLocation(frontmatter, intent.key, intent.type === 'setProperty');
      const index = intent.arrayIndex;

      if (index !== undefined) {
        if (!Number.isSafeInteger(index) || index < 0) throw new Error('Invalid list index.');
        if (value === undefined && index === 0 && intent.type === 'setProperty') parent[name] = [];
        const list: unknown = parent[name];

        if (!Array.isArray(list) || index > list.length) throw new FilePreviewStaleError('List changed: ' + intent.key);

        if (intent.type === 'deleteProperty') {
          const indices = removed.get(list) ?? new Set<number>();

          indices.add(index);
          removed.set(list, indices);
        } else {
          if (isRecord(list[index]) || Array.isArray(list[index])) throw new Error('List objects are read-only.');
          list[index] = Array.isArray(intent.value) ? intent.value : toFrontmatterValue(intent.value, intent.valueType, list[index]);
        }
      } else if (intent.type === 'deleteProperty') {
        delete parent[name];
      } else {
        const previous = intent.previousKey ? propertyLocation(frontmatter, intent.previousKey) : undefined;

        if (previous && value !== undefined) throw new Error('Property already exists: ' + intent.key);
        if (isRecord(value)) throw new Error('Property group is read-only.');
        parent[name] = Array.isArray(intent.value) ? intent.value : toFrontmatterValue(intent.value, intent.valueType, previous ? previous.value : value);
        if (previous) delete previous.parent[previous.name];
      }
    }
    else {
      const existing = frontmatter.tags ?? [];
      const tags = typeof existing === 'string' ? existing.split(/[,\s]+/).filter(Boolean) : existing;

      if (!Array.isArray(tags) || !tags.every(tag => typeof tag === 'string')) throw new Error('Expected tags to be a string or list of strings.');
      const key = (tag: string) => tag.replace(/^#/, '').toLowerCase();
      const names = new Set(tags.map(key));

      for (const name of intent.changes?.keys() ?? []) {
        if (!names.has(name)) throw new FilePreviewStaleError(`Missing frontmatter tag #${name} in ${intent.path}`);
      }

      const merged: string[] = [];

      names.clear();

      for (const current of [...tags, ...intent.add ?? []]) {
        const replacement = intent.changes?.get(key(current));
        const tag = replacement === undefined ? current : replacement;

        if (!tag || names.has(key(tag))) continue;
        names.add(key(tag));
        merged.push(tag);
      }

      frontmatter.tags = merged;
    }
  }

  for (const [list, indices] of removed) {
    for (const index of [...indices].sort((a,b) => b-a)) list.splice(index, 1);
  }
}
