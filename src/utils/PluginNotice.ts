import { Notice } from 'obsidian';

export function showPluginNotice(message: string, duration?: number): void {
  new Notice(`VaultQuery\n${message}`, duration);
}
