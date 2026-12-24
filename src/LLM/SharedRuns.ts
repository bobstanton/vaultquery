export class SharedRuns<T> {
  private readonly inFlight = new Map<string, Promise<T>>();

  public current(key: string): Promise<T> | undefined {
    return this.inFlight.get(key);
  }

  public run(key: string, execute: () => Promise<T>): Promise<T> {
    const existing = this.current(key);

    if (existing) return existing;

    const promise = Promise.resolve().then(execute).finally(() => this.inFlight.delete(key));

    this.inFlight.set(key, promise);

    return promise;
  }
}
