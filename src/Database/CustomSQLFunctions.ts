import type { Database } from 'sql.js';
import { generateFileLink, resolveLinkTarget } from '../utils/MarkdownLinkUtils';
import type { App } from 'obsidian';
import { SharedSQLFunctions } from './SharedSQLFunctions';
import { clearSyncHandlers, registerSyncBridge } from './SyncHandlers';

export class CustomSQLFunctions extends SharedSQLFunctions {
  static clearSyncHandlers(): void {
    clearSyncHandlers();
  }

  static register(db: Database, app: App): void {
    this.registerRegexFunctions(db);
    this.registerPropertyFunctions(db);
    this.registerMeasurementFunctions(db);
    this.registerDateFunctions(db);
    this.registerLinkFunctions(db, (path, subpath, alias) => generateFileLink(app, path, '', subpath, alias ?? ''));
    this.registerPathFunctions(db);
    this.registerGeoFunctions(db);
    this.registerResolveFunctions(db, app);
    registerSyncBridge(db);
  }

  private static registerResolveFunctions(db: Database, app: App): void {
    db.create_function('resolve_link', (wikilink: unknown) => this.resolveLink(app, wikilink, ''));
    db.create_function('resolve_link', (wikilink: unknown, sourcePath: unknown) => this.resolveLink(app, wikilink, sourcePath));
  }

  private static resolveLink(app: App, wikilink: unknown, sourcePath: unknown): string | null {
    if (typeof wikilink !== 'string') return null;

    return resolveLinkTarget(app, wikilink, typeof sourcePath === 'string' ? sourcePath : '').file?.path ?? null;
  }
}
