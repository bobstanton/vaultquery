import { MarkdownPostProcessorContext } from 'obsidian';
import { BaseUserDefinedProcessor } from './BaseUserDefinedProcessor';
import { parseFunctionName } from '../utils/SQLParsingUtils';
import { getErrorMessage } from '../utils/ErrorMessages';

export class FunctionCodeBlockProcessor extends BaseUserDefinedProcessor {
  protected getContainerClass(): string {
    return 'vaultquery-container vaultquery-function';
  }

  protected async processContent(container: HTMLElement, source: string, ctx: MarkdownPostProcessorContext): Promise<void> {
    if (!this.plugin.settings.enableJavaScriptFunctions) {
      this.renderError(container, 'JavaScript SQL functions are disabled. Enable them in VaultQuery settings before using vaultquery-function blocks.');

      return;
    }

    const trimmedSource = source.trim();
    const functionName = parseFunctionName(trimmedSource);

    if (!functionName) {
      this.renderError(container, 'Function must have a name: function myFunc(...) { ... }');

      return;
    }

    try {
      const api = this.requireApi();

      if (api.functionNeedsRecreation(functionName, trimmedSource)) {
        await api.registerCustomFunction(functionName, trimmedSource, ctx.sourcePath);
      }

      this.renderSuccess(container, functionName, trimmedSource);
    }
    catch (error) {
      this.renderError(container, `Failed to create function: ${getErrorMessage(error)}`);
    }
  }

  private renderSuccess(container: HTMLElement, functionName: string, source: string): void {
    const header = container.createDiv({ cls: 'vaultquery-sql-preview-section' });

    const signature = source.match(/function\s+\w+\s*\([^)]*\)/)?.[0] ?? functionName;

    header.createEl('code', { text: signature });
    header.appendText(' registered');
  }
}
