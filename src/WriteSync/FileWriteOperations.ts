import { bodyBytes } from '../Services/NoteEligibility';
import { TFile, getFrontMatterInfo } from 'obsidian';
import type { Vault } from 'obsidian';
import { FilePreviewStaleError } from './FileWriteTypes';

const BOM = '\ufeff';
const withoutBom = (text: string): string => text.startsWith(BOM) ? text.slice(1) : text;

export function assertFileDeletionAllowed(enabled: boolean): void {
  if (!enabled) throw new Error('File deletion is disabled. Enable "Allow file deletion" in VaultQuery settings to delete files.');
}

export function replaceNoteBody(content: string, body: string): string {
  const text = withoutBom(content);
  const info = getFrontMatterInfo(text);
  const prefix = text.slice(0, info.contentStart);

  if (info.exists && body) {
    const previous = text.slice(info.contentStart);
    const start = previous.length - previous.trimStart().length;
    const end = start + previous.trim().length;

    if (body === body.trimStart()) body = previous.slice(0, start) + body;
    if (body === body.trimEnd()) body += previous.slice(end);
  }

  const separator = prefix && body && !prefix.endsWith('\n') ? (prefix.includes('\r\n') ? '\r\n' : '\n') : '';

  return (text === content ? '' : BOM) + prefix + separator + body;
}

export async function processFileContents(vault: Vault, file: TFile, path: string, expected: string, replacement: string, assertAccess: () => void): Promise<void> {
  await vault.process(file, current => {
    assertAccess();

    if (file.path !== path || vault.getAbstractFileByPath(path) !== file || withoutBom(current) !== withoutBom(expected)) {
      throw new FilePreviewStaleError(`File changed before writing: ${path}`);
    }

    return current.startsWith(BOM) && !replacement.startsWith(BOM) ? BOM + replacement : replacement;
  });
}

export interface TextFileSource { file: TFile | null; content: string | null; frontmatterOnly?: boolean; bodyBytes?: number; modified?: number }

export async function readTextFileSource(vault: Vault, path: string, frontmatterOnly = false): Promise<TextFileSource> {
  const file = vault.getAbstractFileByPath(path);

  if (!file) return { file: null, content: null };
  if (!(file instanceof TFile)) throw new FilePreviewStaleError(`File path is occupied by a folder: ${path}`);

  const { size, mtime, ctime } = file.stat;
  const content = await vault.read(file);

  if (file.path !== path || vault.getAbstractFileByPath(path) !== file
    || file.stat.size !== size || file.stat.mtime !== mtime || file.stat.ctime !== ctime) {
    throw new FilePreviewStaleError(`File changed during reading: ${path}`);
  }

  return { file, content: frontmatterOnly ? getFrontMatterInfo(content).frontmatter : content, frontmatterOnly, bodyBytes: frontmatterOnly ? bodyBytes(content) : undefined };
}

export function assertTextFileSource(path: string, expected: TextFileSource, actual: TextFileSource): void {
  if (expected.file !== actual.file || expected.content !== actual.content) {
    throw new FilePreviewStaleError(`File changed since preview: ${path}`);
  }
}
