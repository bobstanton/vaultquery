import { forwardReader } from '../utils/ForwardStream';
import type { ForwardReader } from '../utils/ForwardStream';
import type { ImageReadSource } from './ImageMetadataReader';

const MAX_WHOLE_READ_BYTES = 32 * 1024 * 1024;

export class ImageReadSession {
  public bytesRead = 0;
  public readCalls = 0;
  private reader?: ForwardReader;
  private opened = false;
  private fromUrl = false;
  private buffer = new ArrayBuffer(0);
  private whole?: ArrayBuffer;

  public constructor(private readonly source: ImageReadSource, private readonly canceled: () => boolean) {}

  public async read(length: number): Promise<ArrayBuffer> {
    if (!this.opened) {
      this.opened = true;
      this.reader = await this.source.open?.();
    }

    if (this.reader) {
      const bytes = await this.extend(length, this.reader);

      if (!this.fromUrl || bytes.byteLength === length || this.canceled()) return bytes;
      await this.close();
      this.buffer = new ArrayBuffer(0);
    }

    if (this.whole) return this.whole;

    const url = this.source.resourceUrl();

    if (url && length > 0 && !this.fromUrl) {
      this.fromUrl = true;
      this.reader = responseReader(url, this.source.path, this.source.size);

      try {
        return await this.extend(length, this.reader);
      }
      catch (error) {
        await this.close();
        this.buffer = new ArrayBuffer(0);
        if (this.canceled()) throw error;
      }
    }

    if (length < this.source.size && this.source.size > MAX_WHOLE_READ_BYTES) {
      throw new Error('The leading bytes of this file could not be read, and it is too large to read whole.');
    }

    this.readCalls++;
    this.whole = await this.source.readAll();
    this.bytesRead += this.whole.byteLength;

    return this.whole;
  }

  private async extend(length: number, reader: ForwardReader): Promise<ArrayBuffer> {
    const next = new Uint8Array(length);

    next.set(new Uint8Array(this.buffer));
    let offset = this.buffer.byteLength;

    while (offset < length) {
      if (this.canceled()) throw new Error('Image indexing was canceled.');
      this.readCalls++;
      const read = await reader.read(next, offset, length - offset, offset);

      this.bytesRead += read;
      offset += read;
      if (!read) break;
    }

    this.buffer = offset === length ? next.buffer : next.buffer.slice(0, offset);

    return this.buffer;
  }

  public async close(): Promise<void> {
    const reader = this.reader;

    this.reader = undefined;

    await reader?.cancel();
  }

  public restoreBuffer(buffer: ArrayBuffer): void {
    if (this.whole) this.whole = buffer;
    else this.buffer = buffer;
  }
}

function responseReader(url: string, path: string, size: number): ForwardReader {
  let reader: ForwardReader | undefined;
  let start = 0, end = 0;
  const cancel = async () => {
    const current = reader;

    reader = undefined;

    await current?.cancel();
  };

  return {
    cancel,
    read: async (buffer, offset, length, position) => {
      if (!reader || position >= end) {
        await cancel();

        // These are local app: URLs. requestUrl does not support that protocol or streaming.
        const response = await window.fetch(url, position === 0 && length >= size ? undefined
          : { headers: { range: `bytes=${position}-${position + length - 1}` } });

        if (!response.ok) {
          await response.body?.cancel();

          throw new Error(`This image could not be read (${response.status}): ${path}`);
        }

        start = response.status === 206 ? position : 0;
        end = response.status === 206 ? position + length : size;
        const contentRange = response.headers.get('content-range');

        if (response.status === 206 && contentRange) {
          const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(contentRange);

          if (!match || Number(match[1]) !== position || Number(match[2]) < position || Number(match[2]) >= size
            || (match[3] !== '*' && Number(match[3]) !== size)) {
            await response.body?.cancel();

            throw new Error('The image server returned an unexpected range.');
          }

          end = Number(match[2]) + 1;
        }

        if (!response.body) throw new Error('The image response has no body.');
        reader = forwardReader(response.body.getReader(), path);
      }

      return reader.read(buffer, offset, Math.min(length, end - position), position - start);
    },
  };
}
