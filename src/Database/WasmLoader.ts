import { requestUrl } from 'obsidian';
import type { VaultFileAdapter } from './DatabaseInterface';
import type { WasmSettings } from '../Settings/Settings';
import { logger as rootLogger } from '../utils/logger';
import { sha256Hex } from '../utils/Sha256';
import { CDN_URL, WASM_CACHE_FILENAME } from './SqlJsVersion';

declare const __SQL_WASM_SHA256__: string;

const logger = rootLogger.scope('WasmLoader');

const exifKitVersion = '0.3.0';
const exifKit = {
  url: `https://github.com/bobstanton/exifkit-wasm/releases/download/v${exifKitVersion}/exifkit.wasm`,
  filename: `exifkit-${exifKitVersion}.wasm`,
  sha256: 'e5141967345325799de6bd983394e4dba1d450ba8f0ba2793c4b87f2b7e4b330',
};

interface WasmLoadResult {
  wasmBinary: ArrayBuffer;
  fromCdn: boolean;
}

export async function loadWasmBinary(adapter: VaultFileAdapter, pluginDir: string, wasmSettings: WasmSettings): Promise<WasmLoadResult> {
  const source = wasmSettings.source;
  const filename = source === 'local' ? 'sql-wasm.wasm' : WASM_CACHE_FILENAME;
  const localPath = wasmSettings.customPath.trim() || `${pluginDir}/${filename}`;

  const result = await loadBinary(adapter, source, localPath, CDN_URL);

  if (result.fromCdn || (source === 'auto' && !wasmSettings.customPath.trim())) {
    if (await sha256Hex(result.wasmBinary) !== __SQL_WASM_SHA256__) {
      throw new Error(result.fromCdn ? 'The sql.js download failed SHA-256 verification.' : `Invalid sql.js checksum. Remove ${localPath} and reload the plugin.`);
    }
  }

  return result;
}

export async function loadExifKitModule(adapter: VaultFileAdapter, pluginDir: string, settings: WasmSettings): Promise<WebAssembly.Module> {
  const path = `${pluginDir}/${exifKit.filename}`;
  const result = await loadBinary(adapter, settings.source, path, exifKit.url);

  if (await sha256Hex(result.wasmBinary) !== exifKit.sha256) {
    throw new Error(result.fromCdn ? 'The exifkit download failed SHA-256 verification.' : `Invalid exifkit checksum. Replace ${path} with exifkit ${exifKitVersion}.`);
  }

  const module = await WebAssembly.compile(result.wasmBinary);

  await cacheWasmBinaryIfNeeded(result, adapter, pluginDir, settings, exifKit.filename);

  return module;
}

async function loadBinary(adapter: VaultFileAdapter, source: WasmSettings['source'], localPath: string, url: string): Promise<WasmLoadResult> {
  if (source !== 'cdn') {
    if (await adapter.exists(localPath)) {
      return { wasmBinary: await adapter.readBinary(localPath), fromCdn: false };
    }

    if (source === 'local') {
      throw new Error(`WASM source is set to 'local' but file not found at: ${localPath}`);
    }
  }

  const response = await requestUrl({ url });

  if (response.status < 200 || response.status >= 300) throw new Error(`Failed to fetch WASM from ${url}: HTTP ${response.status}`);

  return { wasmBinary: response.arrayBuffer, fromCdn: true };
}

export async function cacheWasmBinaryIfNeeded(result: WasmLoadResult, adapter: VaultFileAdapter, pluginDir: string, wasmSettings: WasmSettings, filename = WASM_CACHE_FILENAME): Promise<void> {
  if (!result.fromCdn || !wasmSettings.cacheLocally) return;

  try {
    await adapter.writeBinary(`${pluginDir}/${filename}`, result.wasmBinary);
  } catch (error) {
    logger.warn('Failed to cache WASM binary:', error);
  }
}
