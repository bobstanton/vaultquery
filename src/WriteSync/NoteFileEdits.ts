import { normalizePath, type Vault } from 'obsidian';
import { isIndexablePath } from '../OtherFiles/OtherFileContentSettings';
import type { ObsidianEditIntent } from './ObsidianEditIntent';
import { FilePreviewStaleError } from './FileWriteTypes';

function isValidName(name: string): boolean {
  return !!name && name === name.trim() && !name.startsWith('.') && !name.endsWith('.')
    && !/[\\/:*?"<>|]/.test(name) && !Array.from(name).some(char => char.charCodeAt(0) < 32);
}

export function isValidNotePath(path: string): boolean {
  return isIndexablePath(path) && normalizePath(path) === path && path.split('/').every(isValidName);
}

export function assertNotePath(path: string): void {
  if (!isValidNotePath(path)) throw new Error('Enter a vault-relative note path.');
}

export function renamedNotePath(path: string, title: unknown): string {
  if (typeof title !== 'string' || !isValidName(title)) throw new Error('Invalid note title.');

  const extension = path.slice(path.lastIndexOf('.'));

  return path.slice(0, path.lastIndexOf('/') + 1) + title + extension;
}

export function checkNoteDestinations(vault: Vault, intents: ObsidianEditIntent[]): void {
  const targets = new Set<string>();
  const sources = new Set<string>();
  const created = new Set(intents.filter(intent => intent.type === 'createNote').map(intent => intent.path.toLowerCase()));

  for (const intent of intents) {
    if (intent.type !== 'editNoteFile' || !intent.destination) continue;
    const target = intent.destination.toLowerCase();

    if (sources.has(intent.path)) throw new Error('A note can only be renamed once per batch.');

    if (targets.has(target) || created.has(target) || vault.getAbstractFileByPath(intent.destination)) {
      throw new FilePreviewStaleError(`File already exists: ${intent.destination}`);
    }

    targets.add(target);
    sources.add(intent.path);
  }
}
