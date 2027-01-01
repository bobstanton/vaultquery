import { getFrontMatterInfo, stringifyYaml } from 'obsidian';
import type { VaultQuerySettings } from '../Settings/Settings';
import { PathExclusions } from '../utils/PathExclusions';
import { utf8ByteLength } from '../utils/Utf8';

type Limits = Pick<VaultQuerySettings, 'maxFileSizeKB' | 'excludePatterns'>;
const exclusions = new PathExclusions();

export function noteIndexIssue(path: string, size: number, settings: Limits): string | undefined {
  if (size > settings.maxFileSizeKB * 1024) return 'Note exceeds the indexing size limit: ' + path;
  if (exclusions.matches(path, settings.excludePatterns ?? [])) return 'Note is excluded from indexing: ' + path;
}

export function checkNoteWrite(settings: Limits | undefined, path: string, content: string | number): void {
  if (!settings) return;
  const issue = noteIndexIssue(path, typeof content === 'number' ? content : utf8ByteLength(content), settings);

  if (issue) throw new Error(issue);
}

export function bodyBytes(text: string): number {
  return utf8ByteLength(text.slice(getFrontMatterInfo(text).contentStart));
}

export function propertyBytes(properties: Record<string, unknown>): number {
  return Object.keys(properties).length ? utf8ByteLength('---\n' + stringifyYaml(properties).trimEnd() + '\n---\n') : 0;
}
