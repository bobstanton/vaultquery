import { referencesRoot } from '../Parameters/ParameterOptions';
import { hasNotePlaceholders, type ResolveNoteText } from '../Services/NoteText';

export async function resolveProviderIdentifier(value: string, resolve: ResolveNoteText): Promise<string> {
  if (!hasNotePlaceholders(value)) return value;
  if (referencesRoot(value, 'parameter')) throw new Error('Provider identifiers cannot use query parameters.');

  const resolved = await resolve(value);
  const id = resolved.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

  if (!id) throw new Error('The provider identifier must contain a letter or digit.');

  return /^\d/.test(id) ? 'n_' + id : id;
}

export async function resolveProviderNames(source: string, resolve: ResolveNoteText): Promise<string> {
  const lines = source.split('\n');

  for (const [index, line] of lines.entries()) {
    const match = /^(id|storageName)[ \t]*:[ \t]*(.*)$/i.exec(line);

    if (!match) continue;
    const value = match[2].trim().replace(/\s+#.*$/, '').replace(/^(["'])(.*)\1$/, '$2');

    if (!hasNotePlaceholders(value)) continue;
    const id = await resolveProviderIdentifier(value, resolve);

    lines[index] = match[1] + ': ' + JSON.stringify(id);
  }

  return lines.join('\n');
}
