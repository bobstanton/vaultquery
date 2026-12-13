import type { ParameterControlExtension, ParameterKeyExtension, ParameterTypeExtension } from './ParameterTypes';

export class ParameterRegistry {
  private readonly types = new Map<string, ParameterTypeExtension>();
  private readonly controls = new Map<string, ParameterControlExtension>();
  private readonly keys = new Map<string, ParameterKeyExtension>();
  private readonly listeners = new Set<() => void>();

  registerType(extension: ParameterTypeExtension): () => void {
    return this.add(this.types, extension.type, extension);
  }

  registerControl(extension: ParameterControlExtension): () => void {
    return this.add(this.controls, extension.control, extension);
  }

  registerKey(extension: ParameterKeyExtension): () => void {
    return this.add(this.keys, extension.key, extension);
  }

  type(name: string): ParameterTypeExtension | undefined {
    return this.types.get(name);
  }

  control(name: string): ParameterControlExtension | undefined {
    return this.controls.get(name);
  }

  keyExtensions(): Iterable<ParameterKeyExtension> {
    return this.keys.values();
  }

  typeNames(): string[] {
    return [...this.types.keys()];
  }

  controlNames(): string[] {
    return [...this.controls.keys()];
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  private add<T>(map: Map<string, T>, name: string, extension: T): () => void {
    if (map.has(name)) throw new Error(`Parameter extension "${name}" is already registered.`);
    map.set(name, extension);
    this.notify();

    return () => {
      if (map.get(name) !== extension) return;
      map.delete(name);
      this.notify();
    };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
