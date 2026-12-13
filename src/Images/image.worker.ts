import { parseImagePrefix } from './ImageMetadataParser';
import { getErrorMessage } from '../utils/ErrorMessages';

self.onmessage = (event: MessageEvent<{ id: number; buffer: ArrayBuffer; extension: string; size: number }>) => {
  const { id, buffer, extension, size } = event.data;

  try {
    const result = parseImagePrefix(buffer, extension, size);

    self.postMessage({ id, buffer, result }, { transfer: [buffer] });
  } catch (error) {
    self.postMessage({ id, error: getErrorMessage(error) });
  }
};

self.postMessage({ ready: true });
