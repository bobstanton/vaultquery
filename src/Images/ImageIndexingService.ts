import { SnapshotIndexingService } from '../OtherFiles/SnapshotIndexingService';
import { isImageExtension, isIndexableImage } from './ImageSettings';
import { pathExtension } from '../utils/PathUtils';
import { emptyImageFacts } from './ImageMetadataNormalizer';
import { readImageMetadata } from './ImageMetadataReader';
import { ImageMetadataWorker } from './ImageMetadataWorker';
import { logger as rootLogger } from '../utils/logger';
import type { ForwardReader } from '../utils/ForwardStream';
import type { ImageDatabaseOperations } from './ImageDatabaseOperations';
import type { ImageIndexSettings } from './ImageSettings';
import type { ImageIndexState, ImagePublication, IndexedImage } from './ImageTypes';
import type { IndexableFile, OtherFileMetadata } from '../OtherFiles/OtherFileTypes';
import type { ExternalFileMembership, SnapshotOperations, SnapshotRead, SnapshotVault } from '../OtherFiles/SnapshotIndexingService';

const BATCH_GROWTH = 8;
const READ_CONCURRENCY = 6;
const PUBLICATION_INTERVAL_MS = 1_000;
const logger = rootLogger.scope('Images');

interface ImageStore {
  withImageIndex<T>(work: (operations: ImageDatabaseOperations) => T): Promise<T>;
}

interface ImageVault extends SnapshotVault {
  loadExifKit: () => Promise<WebAssembly.Module>;
  resourceUrl(file: IndexableFile): string | null;
  open?(file: IndexableFile): Promise<ForwardReader> | undefined;
}

export class ImageIndexingService extends SnapshotIndexingService<ImageStore, ImageIndexState, IndexedImage, ImageVault> {
  private readonly parser: ImageMetadataWorker;
  public constructor(vault: ImageVault, private readonly settings: ImageIndexSettings,
    database: () => ImageStore | undefined, publish: (publication: ImagePublication) => Promise<void>, external: ExternalFileMembership) {
    super(vault, { database, publish, external, batchGrowth: BATCH_GROWTH, readConcurrency: READ_CONCURRENCY,
      publicationIntervalMs: PUBLICATION_INTERVAL_MS, diagnostics: timing => logger.debug('Image indexing phases', timing) });
    this.parser = new ImageMetadataWorker(vault.loadExifKit);
  }

  public editImage(buffer: ArrayBuffer, change: import('./ImageWriteStaging').ImageChange): Promise<ArrayBuffer> {
    if (!this.settings.enableExifKit) throw new Error('Enable exifkit to edit image metadata.');

    return this.parser.edit(buffer, pathExtension(change.path), change);
  }

  public get enabled(): boolean { return this.settings.indexImageMetadata; }

  public override dispose(): void { super.dispose(); this.parser.dispose(); }

  public selected(path: string): boolean {
    if (!this.enabled || (!this.settings.enableExifKit && pathExtension(path).toLowerCase() === 'cr3')) return false;
    if (this.external.selects(path)) return isImageExtension(pathExtension(path));

    return isIndexableImage(path) && !this.exclusions.matches(path, this.settings.excludePatterns);
  }

  protected withIndex<T>(store: ImageStore, work: (operations: SnapshotOperations<ImageIndexState, IndexedImage>) => T): Promise<T> {
    return store.withImageIndex(work);
  }

  /** A read that failed is tried again; a file with no metadata or an unknown format has been read and stands. */
  protected current(row: ImageIndexState): boolean { return row.metadata_status !== 'read_error'; }
  protected ready(row: IndexedImage): boolean { return row.metadata_status === 'ready'; }
  protected bytes(row: IndexedImage): number { return row.metadata?.length ?? 0; }

  protected stateOf(row: IndexedImage): ImageIndexState {
    const { metadata: _metadata, ...state } = row;

    return state;
  }

  protected async read(file: IndexableFile, metadata: OtherFileMetadata, canceled: () => boolean): Promise<SnapshotRead<IndexedImage> | undefined> {
    const generation = this.dirty.get(file.path);

    if (metadata.size === null || metadata.revision === null) {
      return { generation, row: { ...metadata, ...emptyImageFacts(), metadata_status: 'read_error', metadata_error: 'File statistics are unavailable.', tag_count: 0, bytes_read: 0, metadata: null } };
    }

    const result = await readImageMetadata({
      path: metadata.path, extension: metadata.extension, size: metadata.size,
      resourceUrl: () => this.vault.resourceUrl(file),
      open: () => this.vault.open?.(file),
      readAll: () => this.vault.read(file),
    }, canceled, this.parser.process);

    if (canceled()) return undefined;
    const after = this.vault.getFile(metadata.path);

    if (!after || this.metadata(after).revision !== metadata.revision) return undefined;
    const normalized = result.normalized ?? { facts: emptyImageFacts(), metadata: null, tagCount: 0 };

    return { generation, timing: { ...result.timing, bytesRead: result.bytesRead },
      row: { ...metadata, ...normalized.facts, metadata_status: result.status, metadata_error: result.error,
        tag_count: normalized.tagCount, bytes_read: result.bytesRead, metadata: normalized.metadata } };
  }
}
