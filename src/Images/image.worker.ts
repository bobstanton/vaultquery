import type { ImageChange } from './ImageWriteStaging';
import { initializeExifKit, readCr3 } from './ExifKit';
import { editImage } from './ImageWriter';
import { parseImagePrefix } from './ImageMetadataParser';
import { getErrorMessage } from '../utils/ErrorMessages';

function parseCr3(buffer: ArrayBuffer, size: number) {
  const started = performance.now();

  try {
    const tiff = readCr3(buffer);
    const result = parseImagePrefix(tiff, 'cr3', tiff.byteLength);

    result.parseMs = performance.now() - started - result.normalizeMs;

    return result;
  } catch (error) {
    return { tags: null, header: null, status: 'unsupported', error: getErrorMessage(error),
      nextBytes: buffer.byteLength < size ? Math.min(buffer.byteLength * 2, size) : undefined,
      parseMs: performance.now() - started, normalizeMs: 0 };
  }
}

self.onmessage = (event: MessageEvent<WebAssembly.Module | { change?: ImageChange; id: number; buffer: ArrayBuffer; extension: string; size: number }>) => {
  if (event.data instanceof WebAssembly.Module) {
    initializeExifKit(event.data);

    return;
  }

  const { id, buffer, extension, size } = event.data;

  try {
    if (event.data.change) {
      const output = editImage(buffer, extension, event.data.change);

      self.postMessage({ id, buffer: output }, { transfer: [output] });

      return;
    }

    const result = extension.toLowerCase() === 'cr3' ? parseCr3(buffer, size) : parseImagePrefix(buffer, extension, size);

    self.postMessage({ id, buffer, result }, { transfer: [buffer] });
  } catch (error) {
    self.postMessage({ id, error: getErrorMessage(error) });
  }
};

self.postMessage({ ready: true });
