import { hashString } from '../utils/StringUtils';
import type { QueryResult } from '../VaultQueryAPI';
import { BUILTIN_TYPES } from './ParameterBuiltins';
import { parameterKeys } from './ParameterKeyCatalog';
import { ParameterRegistry } from './ParameterRegistry';
import { VaultQueryParameterScope } from './ParameterScope';
import { ParameterStore } from './ParameterStore';
import { referencedNames, sqlParameterValues } from './ParameterOptions';
import type { ParameterBindings } from './ParameterOptions';
import type { ParameterControlsRenderer } from './ParameterScope';
import type { ParameterControlExtension, ParameterKeyExtension, ParameterKeyInfo, ParameterScope, ParameterScopeRequest, ParameterTypeExtension, VaultQueryParameterAPI } from './ParameterTypes';

export type SourceQueryRunner = (sql: string, sourcePath: string, bindings: ParameterBindings) => Promise<QueryResult[]>;

export class ParameterService implements VaultQueryParameterAPI {
  readonly registry = new ParameterRegistry();
  readonly store = new ParameterStore(this.registry);
  private readonly opened = new WeakMap<ParameterScope, VaultQueryParameterScope>();

  constructor(private readonly runQuery: SourceQueryRunner, private readonly renderControls: ParameterControlsRenderer, controls: readonly ParameterControlExtension[]) {
    for (const type of BUILTIN_TYPES) this.registry.registerType(type);
    for (const control of controls) this.registry.registerControl(control);
  }

  registerType(extension: ParameterTypeExtension): () => void {
    return this.registry.registerType(extension);
  }

  registerControl(extension: ParameterControlExtension): () => void {
    return this.registry.registerControl(extension);
  }

  registerKey(extension: ParameterKeyExtension): () => void {
    return this.registry.registerKey(extension);
  }

  keys(): ParameterKeyInfo[] {
    return parameterKeys(this.registry);
  }

  async openScope(request: ParameterScopeRequest): Promise<ParameterScope> {
    const note = this.store.note(request.sourcePath);
    const signature = hashString(JSON.stringify(request.declarations ?? null));
    const recordKey = request.declarations === undefined ? 'reader'
      : note.claim(request, signature);

    const scope = new VaultQueryParameterScope(request, {
      registry: this.registry,
      note,
      runQuery: (sql, bindings) => this.runQuery(sql, request.sourcePath, bindings),
      renderControls: this.renderControls,
    }, `${request.sourcePath}::${recordKey}`, recordKey);

    await scope.open();
    this.opened.set(scope, scope);

    return scope;
  }

  queryBindings(scope: ParameterScope, sql: string): Record<string, unknown> {
    const opened = this.opened.get(scope);

    if (!opened) throw new Error('Query scopes must come from parameters.openScope.');

    return this.checkedValues(sql, opened.sqlValues(referencedNames(sql, 'parameter') ?? undefined));
  }

  noteBindings(path: string, sql: string): Record<string, unknown> {
    return this.checkedValues(sql, sqlParameterValues(this.store.bindings(path) ?? {}));
  }

  private checkedValues(sql: string, values: Record<string, unknown>): Record<string, unknown> {
    const names = referencedNames(sql, 'parameter');
    const missing = [...names ?? []].filter(name => !Object.prototype.hasOwnProperty.call(values, name));

    if (missing.length) throw new Error(`No parameter named ${missing.map(name => `"${name}"`).join(', ')} is declared.`);

    return values;
  }
}
