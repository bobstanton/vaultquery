import type { Component } from 'obsidian';
import type { ParameterDefinition, ParameterValue } from './ParameterDefinitionTypes';

export type { ParameterDefinition, ParameterRange, ParameterScale, ParameterValue } from './ParameterDefinitionTypes';

export interface ParameterDraft {
  readonly name: string;
  readonly type: string;
  readonly control: string;
}

export interface ParameterControlContext {
  readonly definition: ParameterDefinition;
  readonly key: string;
  getValue(): ParameterValue;
  report(raw: unknown, options?: { continuous?: boolean }): void;
  register(cleanup: () => void): void;
}

export type ParameterDisplay = (value: ParameterValue) => void;

export interface ParameterTypeExtension {
  readonly type: string;
  readonly controls?: readonly string[];
  defaultControl(draft: { min?: number; max?: number; hasOptions: boolean }): string;
  coerce(raw: unknown, definition: ParameterDefinition): ParameterValue | undefined;
  emptyValue(definition: ParameterDefinition): ParameterValue;
}

export interface ParameterControlExtension {
  readonly control: string;
  readonly types?: readonly string[];
  readonly freeEntry?: boolean;
  coerce?(raw: unknown, definition: ParameterDefinition): ParameterValue | undefined;
  validate?(definition: ParameterDefinition, hasOptionsQuery: boolean): string | undefined;
  render(item: HTMLElement, context: ParameterControlContext): ParameterDisplay;
}

export interface ParameterKeyInfo {
  readonly key: string;
  readonly description?: string;
  readonly apply?: string;
  readonly choices?: readonly string[];
  readonly choiceDetails?: Readonly<Record<string, string>>;
  readonly examples?: readonly string[];
}

export interface ParameterKeyExtension {
  readonly key: string;
  readonly description?: string;
  readonly apply?: string;
  readonly choices?: readonly string[];
  readonly choiceDetails?: Readonly<Record<string, string>>;
  readonly examples?: readonly string[];
  parse(raw: unknown, draft: ParameterDraft): { value: unknown } | { error: string };
  decorate?(item: HTMLElement, context: ParameterControlContext): void;
}

export interface ParameterChange {
  readonly names: ReadonlySet<string>;
  readonly continuous: boolean;
  readonly origin?: object;
  readonly definitions: boolean;
}

export interface ParameterSetOptions {
  continuous?: boolean;
  origin?: object;
}

export interface ParameterControlsOptions {
  includeNote?: boolean;
  layout?: 'horizontal' | 'vertical';
  collapsed?: boolean;
}

export interface RenderedParameterControls {
  dispose(): void;
}

export interface ParameterScope {
  readonly definitions: readonly ParameterDefinition[];
  readonly errors: readonly string[];
  values(names?: Iterable<string>): Record<string, ParameterValue>;
  set(changes: Record<string, unknown>, options?: ParameterSetOptions): void;
  publish(values: Record<string, unknown>, options?: { origin?: object }): void;
  provideBindings(root: string, values: Record<string, unknown>): void;
  refreshOptions?(queries: ReadonlySet<string>, origin?: object): Promise<void>;
  onChange(listener: (change: ParameterChange) => void, options?: { delayMs?: number }): () => void;
  renderControls(host: HTMLElement, options?: ParameterControlsOptions): RenderedParameterControls;
}

export interface ParameterScopeRequest {
  sourcePath: string;
  owner: Component;
  declarations?: unknown;
  noteScoped?: boolean;
  order?: number;
  bindings?: Record<string, Record<string, unknown>>;
}

export interface VaultQueryParameterAPI {
  registerType(extension: ParameterTypeExtension): () => void;
  registerControl(extension: ParameterControlExtension): () => void;
  registerKey(extension: ParameterKeyExtension): () => void;
  keys(): ParameterKeyInfo[];
  openScope(request: ParameterScopeRequest): Promise<ParameterScope>;
}
