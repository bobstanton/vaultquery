import type { TableProviderStatus } from './TableProviderTypes';

export const PROVIDER_WAIT_CEILING_MS = 30_000;

export function isProviderTableArriving(status: TableProviderStatus | undefined, waitedMs: number): boolean {
  if (!status || status.lastError || waitedMs >= PROVIDER_WAIT_CEILING_MS) return false;

  return status.snapshotState === 'pending' || status.snapshotState === 'refreshing';
}

export class ProviderSnapshotUnavailableError extends Error {
  public readonly tableName?: string;
  public providerWait?: { tableName: string; timeoutMs: number; status: TableProviderStatus };

  public constructor(message: string, tableName?: string) {
    super(message);
    this.tableName = tableName;
    this.name = 'ProviderSnapshotUnavailableError';
  }
}
