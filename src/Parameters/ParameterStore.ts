import type { ParameterRegistry } from './ParameterRegistry';
import { isParameterValue } from './ParameterBuiltins';
import { changedNames, coerceWith, sameValue } from './ParameterDefinitions';
import type { ParameterDefinition, ParameterScopeRequest, ParameterValue } from './ParameterTypes';

export interface RecordChange {
  names: ReadonlySet<string>;
  continuous: boolean;
  origin?: object;
}

export class ValueRecord {
  private readonly entries = new Map<string, unknown>();
  private readonly listeners = new Set<(change: RecordChange) => void>();

  private snapshot?: Record<string, unknown>;

  bindings(): Record<string, unknown> {
    return this.snapshot ??= Object.freeze(Object.fromEntries(this.entries));
  }

  get(name: string): unknown {
    return this.entries.get(name);
  }

  write(values: ReadonlyMap<string, unknown>, options: { continuous?: boolean; origin?: object } = {}): void {
    const changed = new Set<string>();

    for (const [name, value] of values) {
      if (sameValue(this.entries.get(name), value)) continue;
      if (value === undefined) this.entries.delete(name);
      else this.entries.set(name, value);
      changed.add(name);
    }

    if (!changed.size) return;
    this.snapshot = undefined;
    const change: RecordChange = { names: changed, continuous: options.continuous === true, origin: options.origin };

    for (const listener of [...this.listeners]) listener(change);
  }

  subscribe(listener: (change: RecordChange) => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }
}

interface Declaration {
  order: number;
  definitions: readonly ParameterDefinition[];
}

export class NoteParameters {
  readonly values = new ValueRecord();
  readonly collapsed = new Map<string, boolean>();
  private readonly blocks = new Map<string, ValueRecord>();
  private readonly active = new Set<string>();
  private readonly slots = new Map<string, string>();
  private readonly declarations = new Map<object, Declaration>();
  private readonly publishers = new Map<object, ReadonlyMap<string, unknown>>();
  private readonly declarationListeners = new Set<(names: ReadonlySet<string>) => void>();
  private merged: ParameterDefinition[] | null = null;

  claim({ sourcePath, order, noteScoped, owner }: ParameterScopeRequest, signature: string): string {
    let slot = `${noteScoped ? 'note' : 'block'}:${order ?? signature}`;

    if (order === undefined) {
      let index = 0;

      while (this.active.has(`${sourcePath}:${slot}:${index}`)) index++;
      slot += `:${index}`;
      const id = `${sourcePath}:${slot}`;

      this.active.add(id);
      owner.register(() => this.active.delete(id));
    }

    const key = `${slot}:${signature}`;
    const previous = this.slots.get(slot);

    if (previous && previous !== key) {
      this.blocks.delete(previous);
      this.collapsed.delete(previous);
    }

    this.slots.set(slot, key);

    return key;
  }

  block(key: string): ValueRecord {
    let record = this.blocks.get(key);

    if (!record) {
      record = new ValueRecord();
      this.blocks.set(key, record);
    }

    return record;
  }

  declare(token: object, order: number, definitions: readonly ParameterDefinition[]): void {
    const previous = this.definitions();

    this.declarations.set(token, { order, definitions });
    this.declarationsChanged(previous);
  }

  withdraw(token: object): void {
    const previous = this.definitions();

    if (this.declarations.delete(token)) this.declarationsChanged(previous);
  }

  definitions(): readonly ParameterDefinition[] {
    if (this.merged) return this.merged;
    const seen = new Set<string>();

    this.merged = [];

    for (const declaration of [...this.declarations.values()].sort((left, right) => left.order - right.order)) {
      for (const definition of declaration.definitions) {
        if (seen.has(definition.name)) continue;
        seen.add(definition.name);
        this.merged.push(definition);
      }
    }

    return this.merged;
  }

  earlierNames(token: object): Set<string> {
    const earlier = new Set<string>();

    const current = this.declarations.get(token);

    if (!current) return earlier;

    for (const declaration of this.declarations.values()) {
      if (declaration.order >= current.order) continue;
      for (const definition of declaration.definitions) earlier.add(definition.name);
    }

    return earlier;
  }

  conflicts(token: object): string[] {
    const earlier = this.earlierNames(token);

    return this.declarations.get(token)?.definitions.map(definition => definition.name).filter(name => earlier.has(name)) ?? [];
  }

  setPublished(token: object, entries: Map<string, unknown>, options: { origin?: object } = {}): void {
    const previous = this.publishers.get(token);

    if (!previous && !entries.size) return;
    this.publishers.delete(token);
    if (entries.size) this.publishers.set(token, entries);

    const updates = previous ? new Map(entries) : entries;

    for (const name of previous?.keys() ?? []) {
      if (entries.has(name) || this.definitions().some(definition => definition.name === name)) continue;
      let fallback: unknown;

      for (const other of this.publishers.values()) if (other.has(name)) fallback = other.get(name);
      updates.set(name, fallback);
    }

    this.values.write(updates, options);
  }

  effectiveValues(registry: ParameterRegistry, definitions = this.definitions(), stored = (name: string) => this.values.get(name), names?: Iterable<string>): Record<string, ParameterValue> {
    const wanted = names ? new Set(names) : undefined;
    const values = new Map<string, ParameterValue>();

    for (const definition of definitions) {
      if (wanted && !wanted.has(definition.name)) continue;
      values.set(definition.name, coerceWith(registry, definition, stored(definition.name)) ?? definition.defaultValue);
    }

    for (const name of this.publishedNames()) {
      if (values.has(name) || (wanted && !wanted.has(name))) continue;
      const value = this.values.get(name);

      if (isParameterValue(value)) values.set(name, value);
    }

    return Object.fromEntries(values);
  }

  publishedNames(): Set<string> {
    const names = new Set<string>();

    for (const published of this.publishers.values()) for (const name of published.keys()) names.add(name);

    return names;
  }

  onDeclarationsChange(listener: (names: ReadonlySet<string>) => void): () => void {
    this.declarationListeners.add(listener);

    return () => this.declarationListeners.delete(listener);
  }

  private declarationsChanged(previous: readonly ParameterDefinition[]): void {
    this.merged = null;
    const names = changedNames(previous, this.definitions());

    if (names.size) for (const listener of [...this.declarationListeners]) listener(names);
  }
}

export class ParameterStore {
  private readonly notes = new Map<string, NoteParameters>();

  private readonly snapshots = new WeakMap<NoteParameters, { definitions: readonly ParameterDefinition[]; raw: object; values: Record<string, unknown> }>();

  constructor(private readonly registry: ParameterRegistry) {}

  bindings(path: string): Record<string, unknown> | undefined {
    const note = this.notes.get(path);

    if (!note) return;
    const definitions = note.definitions();
    const raw = note.values.bindings();
    const snapshot = this.snapshots.get(note);

    if (snapshot?.raw === raw && snapshot.definitions === definitions) return snapshot.values;
    const values = Object.freeze(note.effectiveValues(this.registry));

    this.snapshots.set(note, { definitions, raw, values });

    return values;
  }

  note(path: string): NoteParameters {
    let note = this.notes.get(path);

    if (!note) {
      note = new NoteParameters();
      this.notes.set(path, note);
    }

    return note;
  }

  delete(path: string): void {
    this.notes.delete(path);
  }

  rename(oldPath: string, newPath: string): void {
    const note = this.notes.get(oldPath);

    if (!note || oldPath === newPath) return;
    this.notes.delete(oldPath);
    this.notes.set(newPath, note);
  }
}
