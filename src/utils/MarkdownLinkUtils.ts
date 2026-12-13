import { TFile } from 'obsidian';
import type { App } from 'obsidian';

interface ResolvedLink {
  file: TFile | null;
  linkpath: string;
  subpath: string;
}

export function resolveLinkTarget(app: App, link: string, sourcePath: string): ResolvedLink {
  let text = link.trim();

  if (text.startsWith('[[') && text.endsWith(']]')) text = text.slice(2, -2);

  const pipe = text.indexOf('|');

  if (pipe !== -1) text = text.slice(0, pipe);

  const hash = text.indexOf('#');
  const linkpath = (hash === -1 ? text : text.slice(0, hash)).trim();
  const subpath = hash === -1 ? '' : text.slice(hash);

  if (!linkpath) return { file: null, linkpath, subpath };

  const exact = app.vault.getAbstractFileByPath(linkpath);

  return { file: exact instanceof TFile ? exact : app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath), linkpath, subpath };
}

export function generateFileLink(app: App, target: string, sourcePath = '', subpath = '', alias = ''): string {
  const link = resolveLinkTarget(app, target, sourcePath);

  if (link.file) return app.fileManager.generateMarkdownLink(link.file, sourcePath, link.subpath + subpath, alias);

  return formatWikiLink(link.linkpath + link.subpath + subpath, alias);
}

export function formatWikiLink(target: string, text: string): string {
  return text && text !== target ? `[[${target}|${text}]]` : `[[${target}]]`;
}
