export interface AttachedDatabaseOptions {
  id: string;
  path: string;
  loadMode?: 'lazy' | 'eager';
  refresh?: 'watch' | 'interval' | 'manual';
  refreshMinutes?: number;
}

export interface AttachedDatabaseSchema {
  name: string;
  type: 'table' | 'view';
  columns: { name: string; type: string }[];
  indexes: { name: string; unique: boolean; columns: string[] }[];
}

export interface AttachedDatabaseStatus extends Required<AttachedDatabaseOptions> {
  state: 'pending' | 'loading' | 'ready' | 'error';
  sourcePath?: string;
  bytes?: number;
  tableCount?: number;
  lastRefreshAt?: number;
  error?: string;
}

export interface AttachedDatabaseRegistration {
  refresh(): Promise<void>;
  unregister(): void;
}

export interface AttachedDatabaseChange {
  id: string;
  tables: string[];
}
