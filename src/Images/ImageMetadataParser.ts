import { DOMParser, onErrorStopParsing } from '@xmldom/xmldom';
import ExifReader from 'exifreader';
import type { ExpandedTags } from 'exifreader';
import { isHeaderOnlyFormat } from './ImageSettings';
import { readHeaderDimensions } from './ImageHeaderReader';
import type { HeaderDimensions } from './ImageHeaderReader';
import { emptyImageFacts, normalizeHeaderDimensions, normalizeImageTags } from './ImageMetadataNormalizer';
import type { NormalizedImage } from './ImageMetadataNormalizer';
import type { ImageMetadataStatus } from './ImageTypes';
import { getErrorMessage } from '../utils/ErrorMessages';

export interface ImagePrefixResult {
  tags: ExpandedTags | null;
  header: HeaderDimensions | null;
  normalized?: NormalizedImage;
  status: ImageMetadataStatus;
  error: string | null;
  nextBytes?: number;
  parseMs: number;
  normalizeMs: number;
}

const domParser = new DOMParser({ onError: onErrorStopParsing });

export type ImagePrefixProcessor = (buffer: ArrayBuffer, extension: string, size: number) => Promise<{ buffer: ArrayBuffer; result: ImagePrefixResult }>;

function orfAsTiff(buffer: ArrayBuffer): ArrayBuffer {
  const view = new DataView(buffer);
  const little = view.getUint16(0) === 0x4949;
  const magic = view.getUint16(2, little);

  if ((!little && view.getUint16(0) !== 0x4d4d) || (magic !== 0x4f52 && magic !== 0x5352)) throw new Error('Invalid ORF header.');

  const copy = buffer.slice(0);

  new DataView(copy).setUint16(2, 42, little);

  return copy;
}

export function parseImagePrefix(buffer: ArrayBuffer, extension: string, size: number): ImagePrefixResult {
  const result: ImagePrefixResult = { tags: null, header: null, status: 'ready', error: null, parseMs: 0, normalizeMs: 0 };
  const started = performance.now();

  try {
    if (isHeaderOnlyFormat(extension)) {
      result.header = readHeaderDimensions(extension, buffer);
      if (!result.header) { result.status = 'unsupported'; result.error = 'No parser reads this format.'; }
    } else {
      const format = extension.toLowerCase();

      result.tags = ExifReader.load(format === 'orf' ? orfAsTiff(buffer) : buffer, { expanded: true, includeUnknown: true, includeOffsets: true,
        excludeTags: { mpf: ['Images'] }, domParser });

      const range = result.tags.metadataRange;

      if (buffer.byteLength < size && ['orf', 'tif', 'tiff'].includes(format)) {
        const view = new DataView(buffer);
        const exif = result.tags.exif;
        const offsets = [view.getUint32(4, view.getUint16(0) === 0x4949), exif?.['Exif IFD Pointer']?.value, exif?.['GPS Info IFD Pointer']?.value];

        if (offsets.some(offset => offset !== undefined && offset >= buffer.byteLength)) result.nextBytes = size;
      }

      if (range?.complete === false) {
        if (buffer.byteLength >= size) {
          result.status = 'unsupported'; result.error = 'The image metadata is incomplete in the source file.'; result.tags = null;
        } else result.nextBytes = Math.min(Math.max(Number.isFinite(range.end) ? range.end : 0, buffer.byteLength * 2, 1), size);
      }
    }
  } catch (error) {
    result.status = error instanceof Error && error.name === 'MetadataMissingError' ? 'no_metadata' : 'unsupported';
    result.error = getErrorMessage(error);
  } finally {
    result.parseMs = performance.now() - started;
  }

  if (!result.nextBytes) {
    const normalizeStarted = performance.now();

    result.normalized = result.tags ? normalizeImageTags(result.tags, extension.toLowerCase()) : result.header ? normalizeHeaderDimensions(result.header)
      : { facts: emptyImageFacts(), metadata: null, tagCount: 0 };

    result.normalizeMs = performance.now() - normalizeStarted;
  }

  result.tags = null; result.header = null;

  return result;
}
