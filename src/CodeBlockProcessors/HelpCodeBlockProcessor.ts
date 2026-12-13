import * as vaultqueryHelp from '../generated-help/vaultquery-help.generated';
import { App } from 'obsidian';
import type { VaultQueryPluginContext } from '../types/PluginContext';
import { BaseHelpCodeBlockProcessor } from './BaseHelpCodeBlockProcessor';

export class HelpCodeBlockProcessor extends BaseHelpCodeBlockProcessor {
  public constructor(app: App, plugin: VaultQueryPluginContext) {
    super(app, plugin, 'vaultquery-help', vaultqueryHelp);
  }
}
