import { changedNames, coerceWith, parseParameterDefinitions, sameValue } from './ParameterDefinitions';
import { isParameterValue } from './ParameterBuiltins';
import { referencesAny, referencesRoot, resolveParameterOptions, sqlParameterValues } from './ParameterOptions';
import type { ParameterBindings, RunParameterQuery } from './ParameterOptions';
import type { ParameterRegistry } from './ParameterRegistry';
import type { NoteParameters, RecordChange, ValueRecord } from './ParameterStore';
import type { ParameterChange, ParameterControlsOptions, ParameterDefinition, ParameterScope, ParameterScopeRequest, ParameterSetOptions, ParameterValue, RenderedParameterControls } from './ParameterTypes';

export type ParameterControlsRenderer = (scope: VaultQueryParameterScope, host: HTMLElement, options: ParameterControlsOptions) => RenderedParameterControls;

export interface ParameterScopeServices {
  registry: ParameterRegistry;
  note: NoteParameters;
  runQuery: RunParameterQuery;
  renderControls: ParameterControlsRenderer;
}

interface Listener {
  callback: (change: ParameterChange) => void;
  delayMs: number;
  pending?: ParameterChange;
  timer?: number;
}

export function mergeChange(pending: ParameterChange | undefined, change: ParameterChange): ParameterChange {
  if (!pending) return change;

  return {
    names: new Set([...pending.names, ...change.names]),
    continuous: pending.continuous && change.continuous,
    origin: pending.origin === change.origin ? change.origin : undefined,
    definitions: pending.definitions || change.definitions,
  };
}

export class VaultQueryParameterScope implements ParameterScope {
  private readonly note: NoteParameters;
  private readonly record: ValueRecord | undefined;
  private readonly token = {};
  private readonly listeners = new Set<Listener>();
  private readonly strips = new Set<RenderedParameterControls>();
  private readonly cleanups: Array<() => void> = [];
  private declared: ParameterDefinition[] = [];
  private resolved: readonly ParameterDefinition[] = [];
  private localNames = new Set<string>();
  private parseErrors: string[] = [];
  private optionErrors: string[] = [];
  private bindings: ParameterBindings;
  private revision = 0;
  private resolving = false;
  private batch: { names: Set<string>; continuous: boolean; origin?: object } | null = null;
  private closed = false;

  constructor(private readonly request: ParameterScopeRequest, private readonly services: ParameterScopeServices, readonly key: string, private readonly recordKey: string) {
    this.note = services.note;
    this.bindings = { ...request.bindings };
    this.record = request.noteScoped ? this.note.values : request.declarations === undefined ? undefined : this.note.block(recordKey);
  }

  async open(): Promise<void> {
    this.request.owner.register(() => this.close());
    this.parse();
    this.setResolved(this.declared);
    if (this.request.noteScoped) this.note.declare(this.token, this.request.order ?? 0, this.declared);
    if (this.record && this.record !== this.note.values) this.cleanups.push(this.record.subscribe(change => this.receive(change, true)));
    this.cleanups.push(this.note.values.subscribe(change => this.receive(change, this.record === this.note.values)));
    this.cleanups.push(this.note.onDeclarationsChange(names => this.noteDeclarationsChanged(names)));

    this.cleanups.push(this.services.registry.onChange(() => {
      this.parse();
      void this.resolve(true);
    }));

    try {
      await this.resolve(false);
    } catch (error) {
      this.close();

      throw error;
    }
  }

  get registry(): ParameterRegistry {
    return this.services.registry;
  }

  get definitions(): readonly ParameterDefinition[] {
    if (this.request.noteScoped) return this.note.definitions();

    return [...this.resolved, ...this.note.definitions().filter(definition => !this.localNames.has(definition.name))];
  }

  get collapsed(): boolean | undefined {
    return this.note.collapsed.get(this.recordKey);
  }

  setCollapsed(collapsed: boolean): void {
    this.note.collapsed.set(this.recordKey, collapsed);
  }

  get localDefinitions(): readonly ParameterDefinition[] {
    return this.resolved;
  }

  get errors(): readonly string[] {
    const conflicts = this.request.noteScoped ? this.note.conflicts(this.token).map(name => `Parameter "${name}" is already declared earlier in this note; the earlier declaration is used.`) : [];

    return [...this.parseErrors, ...conflicts, ...this.optionErrors];
  }

  values(names?: Iterable<string>): Record<string, ParameterValue> {
    const wanted = names instanceof Set ? names : names ? new Set(names) : undefined;
    const values = new Map<string, ParameterValue>();

    for (const definition of this.definitions) {
      if (wanted && !wanted.has(definition.name)) continue;
      values.set(definition.name, coerceWith(this.services.registry, definition, this.storedValue(definition.name)) ?? definition.defaultValue);
    }

    for (const name of this.note.publishedNames()) {
      if (values.has(name) || (wanted && !wanted.has(name))) continue;
      const value = this.note.values.get(name);

      if (isParameterValue(value)) values.set(name, value);
    }

    return Object.fromEntries(values);
  }

  sqlValues(names?: Iterable<string>): Record<string, unknown> {
    return sqlParameterValues(this.values(names));
  }

  set(changes: Record<string, unknown>, options: ParameterSetOptions = {}): void {
    if (this.closed) return;
    const local = new Map<string, unknown>();
    const shared = new Map<string, unknown>();
    const definitions = new Map(this.definitions.map(definition => [definition.name, definition]));

    for (const [name, raw] of Object.entries(changes)) {
      const definition = definitions.get(name);
      const value = definition ? coerceWith(this.services.registry, definition, raw) : undefined;

      if (value === undefined) continue;
      (this.localNames.has(name) && this.record ? local : shared).set(name, value);
    }

    this.batched(options, () => {
      if (local.size) this.record?.write(local, options);
      if (shared.size) this.note.values.write(shared, options);
    });
  }

  publish(values: Record<string, unknown>, options: { origin?: object } = {}): void {
    if (this.closed) return;
    const noteDefinitions = new Map(this.note.definitions().map(definition => [definition.name, definition]));
    const entries = new Map<string, unknown>();

    for (const [name, raw] of Object.entries(values)) {
      const definition = noteDefinitions.get(name);
      const value = definition ? coerceWith(this.services.registry, definition, raw) : raw;

      if (value !== undefined) entries.set(name, value);
    }

    this.note.setPublished(this.token, entries, options);
  }

  provideBindings(root: string, values: Record<string, unknown>): void {
    if (this.closed || sameValue(this.bindings[root], values)) return;
    this.bindings = { ...this.bindings, [root]: values };

    if (this.declared.some(definition => referencesRoot(definition.optionsQuery, root))) void this.resolve(true);
  }

  async refreshOptions(queries: ReadonlySet<string>, origin?: object): Promise<void> {
    if (this.closed || !this.declared.some(definition => definition.optionsQuery && queries.has(definition.optionsQuery))) return;

    await this.resolve(true, queries, origin);
  }

  onChange(callback: (change: ParameterChange) => void, options: { delayMs?: number } = {}): () => void {
    if (this.closed) return () => {};
    const listener: Listener = { callback, delayMs: options.delayMs ?? 0 };

    this.listeners.add(listener);

    return () => {
      if (listener.timer !== undefined) window.clearTimeout(listener.timer);
      this.listeners.delete(listener);
    };
  }

  renderControls(host: HTMLElement, options: ParameterControlsOptions = {}): RenderedParameterControls {
    if (this.closed) return { dispose: () => {} };
    const rendered = this.services.renderControls(this, host, options);
    const strip: RenderedParameterControls = {
      dispose: () => {
        if (!this.strips.delete(strip)) return;
        rendered.dispose();
      },
    };

    this.strips.add(strip);

    return strip;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cleanups.forEach(cleanup => cleanup());
    for (const strip of [...this.strips]) strip.dispose();
    for (const listener of this.listeners) if (listener.timer !== undefined) window.clearTimeout(listener.timer);
    this.listeners.clear();
    this.note.setPublished(this.token, new Map());
    if (this.request.noteScoped) this.note.withdraw(this.token);
  }

  private parse(): void {
    const parsed = parseParameterDefinitions(this.request.declarations, this.services.registry);

    this.declared = parsed.definitions;
    this.parseErrors = parsed.errors;
  }

  private setResolved(next: readonly ParameterDefinition[]): void {
    this.resolved = next;
    this.localNames = new Set(next.map(definition => definition.name));
  }

  private storedValue(name: string): unknown {
    return this.record && this.localNames.has(name) ? this.record.get(name) : this.note.values.get(name);
  }

  private outerValues(): Record<string, unknown> {
    const values = this.values();

    if (this.request.noteScoped) {
      const earlier = this.note.earlierNames(this.token);

      for (const { name } of this.note.definitions()) if (!earlier.has(name)) delete values[name];
    }

    for (const name of this.localNames) delete values[name];

    return values;
  }

  private async resolve(notify: boolean, queries?: ReadonlySet<string>, origin?: object): Promise<void> {
    const revision = ++this.revision;

    if (!this.declared.some(definition => definition.optionsQuery)) {
      this.optionErrors = [];
      if (notify) this.definitionsChanged(this.declared);

      return;
    }

    const reuse = queries && !this.resolving && !this.optionErrors.length
      ? { queries, previous: new Map(this.resolved.map(def => [def.name, def])), values: this.values() }
      : undefined;

    this.resolving = true;

    try {
      const result = await resolveParameterOptions(this.declared, this.services.registry, this.services.runQuery, name => this.storedValue(name), this.outerValues(), this.bindings, reuse);

      if (this.closed || revision !== this.revision) return;
      const errorsChanged = !sameValue(this.optionErrors, result.errors);

      this.optionErrors = result.errors;
      this.definitionsChanged(result.definitions, notify, origin, errorsChanged);
    } finally {
      if (revision === this.revision) this.resolving = false;
    }
  }

  private definitionsChanged(next: ParameterDefinition[], notify = true, origin?: object, errorsChanged = false): void {
    const changed = changedNames(this.resolved, next);

    this.setResolved(next);
    if (this.request.noteScoped) this.note.declare(this.token, this.request.order ?? 0, next);
    if (notify && (changed.size || errorsChanged)) this.emit({ names: changed, continuous: false, definitions: true, origin });
  }

  private noteDeclarationsChanged(changed: ReadonlySet<string>): void {
    if (this.closed) return;
    const visible = new Set([...changed].filter(name => !this.localNames.has(name)));

    if (!visible.size) return;
    this.emit({ names: visible, continuous: false, definitions: true });
    this.refreshDependentOptions(visible);
  }

  private receive(change: RecordChange, local: boolean): void {
    if (this.closed) return;
    const names = local ? new Set(change.names) : new Set([...change.names].filter(name => !this.localNames.has(name) || this.record === this.note.values));

    if (!names.size) return;

    if (this.batch) {
      for (const name of names) this.batch.names.add(name);

      return;
    }

    this.emit({ names, continuous: change.continuous, origin: change.origin, definitions: false });
    this.refreshDependentOptions(names);
  }

  private batched(options: ParameterSetOptions, write: () => void): void {
    this.batch = { names: new Set(), continuous: options.continuous === true, origin: options.origin };

    try {
      write();
    } finally {
      const batch = this.batch;

      this.batch = null;

      if (batch.names.size) {
        this.emit({ names: batch.names, continuous: batch.continuous, origin: batch.origin, definitions: false });
        this.refreshDependentOptions(batch.names);
      }
    }
  }

  private refreshDependentOptions(names: ReadonlySet<string>): void {
    const queries = new Set<string>();

    for (const { optionsQuery } of this.declared) {
      if (optionsQuery && referencesAny(optionsQuery, 'parameter', names)) queries.add(optionsQuery);
    }

    if (queries.size) void this.resolve(true, queries);
  }

  private emit(change: ParameterChange): void {
    for (const listener of [...this.listeners]) {
      if (listener.delayMs <= 0) {
        listener.callback(change);
        continue;
      }

      listener.pending = mergeChange(listener.pending, change);
      if (listener.timer !== undefined && change.continuous) continue;
      if (listener.timer !== undefined) window.clearTimeout(listener.timer);

      listener.timer = window.setTimeout(() => {
        const merged = listener.pending;

        listener.timer = undefined;
        listener.pending = undefined;
        if (merged && this.listeners.has(listener)) listener.callback(merged);
      }, listener.delayMs);
    }
  }
}
