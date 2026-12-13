export type RemoteBlockLine = { kind: 'blank' | 'comment' | 'body' | 'header' | 'paging' | 'invalid' } | { kind: 'entry'; key: string; value: string };

export const REMOTE_BODY_BLOCK = '|';

const SECTIONS = new Map<string, 'header' | 'paging'>([['headers', 'header'], ['paging', 'paging']]);

export function remoteBlockScanner(): (line: string) => RemoteBlockLine {
  let section: { kind: 'header' | 'paging'; indent: number } | undefined;
  let bodyIndent: number | undefined;

  return line => {
    const text = line.trimStart();
    const indent = line.length - text.length;

    if (bodyIndent !== undefined && (!text || indent > bodyIndent)) return { kind: 'body' };
    bodyIndent = undefined;
    if (!text) return { kind: 'blank' };
    if (text.startsWith('#')) return { kind: 'comment' };
    if (section && indent > section.indent) return { kind: section.kind };
    section = undefined;
    const [, key, value] = /^([A-Za-z]+)\s*:\s*(.*?)\s*$/.exec(text) ?? [];

    if (key === undefined) return { kind: 'invalid' };
    if (key === 'body' && value === REMOTE_BODY_BLOCK) bodyIndent = indent;
    const kind = SECTIONS.get(key);

    if (kind) section = { kind, indent };

    return { kind: 'entry', key, value };
  };
}
