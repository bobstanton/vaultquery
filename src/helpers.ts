/**
 * Helper functions for third-party plugins to access the VaultQuery API.
 */

import type { IVaultQueryAPI } from './VaultQueryAPI';
import type { VaultQueryTableProvider } from './Providers/TableProviderTypes';
import { getErrorMessage } from './utils/ErrorMessages';

export const VAULTQUERY_API_READY_EVENT = 'vaultquery:api-ready';

export interface WaitForAPIOptions {
  timeoutMs?: number;
  /** If true, also waits for indexing to complete before returning (default: false) */
  waitForReady?: boolean;
}

export interface VaultQueryProviderRegistrationLogger {
  debug?: (message: string) => void;
  info?: (message: string) => void;
  warn?: (message: string) => void;
  error?: (message: string, error?: unknown) => void;
}

export interface RegisterVaultQueryTableProvidersOptions {
  /** Stable plugin id used in log messages */
  pluginId: string;
  /** Provider objects to register with VaultQuery */
  providers: VaultQueryTableProvider[];
  /** Optional logger; defaults to console */
  logger?: VaultQueryProviderRegistrationLogger;
}

export interface ManagedVaultQueryTableProviderRegistration {
  dispose(): Promise<void>;
}

export type VaultQueryAppLike = object & {
  plugins?: {
    enabledPlugins?: ReadonlySet<string>;
    plugins?: Record<string, { api?: IVaultQueryAPI; declareProviderDefinitionBlockLanguages?: (languages: readonly string[]) => void }>;
  };
  workspace?: {
    on(name: string, callback: () => void): unknown;
    offref(ref: unknown): void;
  };
};

export function getDeclaredProviderBlockLanguages(): Set<string> {
  const store: Window & { __vaultQueryDeclaredProviderBlockLanguages?: Set<string> } = window;

  return (store.__vaultQueryDeclaredProviderBlockLanguages ??= new Set<string>());
}

export function declareVaultQueryProviderBlockLanguages(app: VaultQueryAppLike, languages: readonly string[]): void {
  const declared = getDeclaredProviderBlockLanguages();

  for (const language of languages) {
    declared.add(language);
  }

  app.plugins?.plugins?.vaultquery?.declareProviderDefinitionBlockLanguages?.(languages);
}

/**
 * Get the VaultQuery API if the plugin is loaded and enabled.
 * Returns null if VaultQuery is not installed or not yet initialized.
 *
 * @param app - An Obsidian-like app object with plugin registry access
 * @returns The VaultQuery API or null if not available
 *
 * @example
 * ```typescript
 * import { getVaultQueryAPI } from 'vaultquery/api';
 *
 * const api = getVaultQueryAPI(this.app);
 * if (api) {
 *   const results = await api.query('SELECT path FROM notes');
 * }
 * ```
 */
export function getVaultQueryAPI(app: VaultQueryAppLike): IVaultQueryAPI | null {
  return app.plugins?.plugins?.vaultquery?.api ?? null;
}

/**
 * Whether the VaultQuery plugin is turned on in this vault. True while it is still
 * starting, when `getVaultQueryAPI()` returns null. Use it to tell "not installed"
 * from "not ready yet".
 *
 * @param app - An Obsidian-like app object with plugin registry access
 */
export function isVaultQueryEnabled(app: VaultQueryAppLike): boolean {
  return app.plugins?.enabledPlugins?.has('vaultquery') === true || app.plugins?.plugins?.vaultquery !== undefined;
}

/**
 * Wait for the VaultQuery API to become available.
 * Useful when a plugin loads before VaultQuery, especially on mobile.
 * Resolves to null at once when VaultQuery is not turned on, rather than after the timeout.
 *
 * @param app - An Obsidian-like app object with plugin registry access
 * @param options - How long to wait, and whether to wait for indexing too
 * @returns The VaultQuery API, or null if VaultQuery is not turned on or did not start in time
 *
 * @example
 * ```typescript
 * import { waitForVaultQueryAPI } from 'vaultquery/api';
 *
 * // In a plugin's onload():
 * const api = await waitForVaultQueryAPI(this.app);
 *
 * if (!api) {
 *   console.warn('VaultQuery not available');
 *   return;
 * }
 *
 * // API is ready
 * await api.waitForIndexing();
 * const results = await api.query('SELECT path FROM notes');
 * ```
 */
export async function waitForVaultQueryAPI(app: VaultQueryAppLike, options?: WaitForAPIOptions): Promise<IVaultQueryAPI | null> {
  const timeoutMs = options?.timeoutMs ?? 10_000;

  let api = getVaultQueryAPI(app);

  const workspace = app.workspace;
  const turnedOff = app.plugins?.enabledPlugins !== undefined && !isVaultQueryEnabled(app);

  if (api === null && workspace && !turnedOff) {
    api = await new Promise<IVaultQueryAPI | null>((resolve) => {
      const finish = (): void => {
        window.clearTimeout(timeoutId);
        workspace.offref(ref);
        resolve(getVaultQueryAPI(app));
      };

      const ref = workspace.on(VAULTQUERY_API_READY_EVENT, finish);
      const timeoutId = window.setTimeout(finish, timeoutMs);
    });
  }

  if (api !== null && options?.waitForReady) {
    await api.waitForIndexing();
  }

  return api;
}

function resolveProviderLogger(logger?: VaultQueryProviderRegistrationLogger): Required<VaultQueryProviderRegistrationLogger> {
  return {
    debug: logger?.debug ?? ((message) => console.debug(message)),
    info: logger?.info ?? ((message) => console.debug(message)),
    warn: logger?.warn ?? ((message) => console.warn(message)),
    error: logger?.error ?? ((message, error) => console.error(message, error)),
  };
}

export async function registerVaultQueryTableProviders(app: VaultQueryAppLike, options: RegisterVaultQueryTableProvidersOptions): Promise<ManagedVaultQueryTableProviderRegistration> {
  declareVaultQueryProviderBlockLanguages(app, options.providers.map(provider => provider.definitionBlock.language));

  const manager = new VaultQueryTableProviderRegistrationManager(app, options);

  await manager.start();

  return manager;
}

class VaultQueryTableProviderRegistrationManager implements ManagedVaultQueryTableProviderRegistration {
  private readonly logger: Required<VaultQueryProviderRegistrationLogger>;
  private readyRef: unknown = null;
  private api: IVaultQueryAPI | null = null;
  private readonly registered = new Set<string>();
  private pending: Promise<void> = Promise.resolve();
  private retry?: number;
  private disposed = false;

  public constructor(private readonly app: VaultQueryAppLike, private readonly options: RegisterVaultQueryTableProvidersOptions) {
    this.logger = resolveProviderLogger(options.logger);
  }

  public async start(): Promise<void> {
    if (this.app.workspace) {
      this.readyRef = this.app.workspace.on(VAULTQUERY_API_READY_EVENT, () => void this.register());
    }

    await this.register();
  }

  public async dispose(): Promise<void> {
    this.disposed = true;

    if (this.readyRef !== null) {
      this.app.workspace?.offref(this.readyRef);
      this.readyRef = null;
    }

    if (this.retry !== undefined) window.clearTimeout(this.retry);
    await this.pending;
    const api = this.api;

    if (!api) return;
    this.api = null;

    for (const id of this.registered) {
      try {
        await api.unregisterTableProvider(id);
      }
      catch (error) {
        this.logger.warn(`[VaultQuery] ${this.options.pluginId}: failed to unregister table provider ${id}: ${getErrorMessage(error)}`);
      }
    }

    this.registered.clear();
  }

  private register(retry = true): Promise<void> {
    this.pending = this.pending.then(async () => {
      const api = getVaultQueryAPI(this.app);

      if (this.disposed || !api || !api.getCapabilities().thirdPartyProviderTablesEnabled) return;

      if (this.api !== api) {
        this.api = api;
        this.registered.clear();
      }

      for (const provider of this.options.providers) {
        if (this.disposed || this.api !== getVaultQueryAPI(this.app)) return;
        if (this.registered.has(provider.id)) continue;

        try {
          await api.registerTableProvider(provider);
          this.registered.add(provider.id);
        }
        catch (error) {
          this.logger.error(`[VaultQuery] ${this.options.pluginId}: registration failed for ${provider.id}`, error);

          if (retry && !this.disposed && this.retry === undefined) {
            this.retry = window.setTimeout(() => {
              this.retry = undefined;
              void this.register(false);
            }, 5000);
          }
        }
      }
    });

    return this.pending;
  }
}
