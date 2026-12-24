interface ExifKit extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  allocate(size: number): number;
  result_ptr(): number;
  read_cr3(): number;
  write_image(size: number): number;
}

function isExifKit(exports: WebAssembly.Exports): exports is ExifKit {
  return exports.memory instanceof WebAssembly.Memory && typeof exports.allocate === 'function'
    && typeof exports.result_ptr === 'function' && typeof exports.read_cr3 === 'function' && typeof exports.write_image === 'function';
}

let kit: ExifKit | undefined;

export function initializeExifKit(compiled: WebAssembly.Module): void {
  const { exports } = new WebAssembly.Instance(compiled);

  if (!isExifKit(exports)) throw new Error('Invalid exifkit module.');
  kit = exports;
}

function run(input: ArrayBuffer, commands?: Uint8Array): ArrayBuffer {
  if (!kit) throw new Error('The exifkit runtime is unavailable.');
  const address = kit.allocate(input.byteLength + (commands?.length ?? 0));
  const memory = new Uint8Array(kit.memory.buffer, address);

  memory.set(new Uint8Array(input));
  if (commands) memory.set(commands, input.byteLength);
  const length = commands ? kit.write_image(input.byteLength) : kit.read_cr3();
  const output = new Uint8Array(kit.memory.buffer, kit.result_ptr(), Math.abs(length));

  if (length <= 0) throw new Error(new TextDecoder().decode(output));

  return output.slice().buffer;
}

export function updateExif(input: ArrayBuffer, edits: string[]): ArrayBuffer {
  return run(input, new TextEncoder().encode(edits.join('\0') + '\0'));
}

export function readCr3(input: ArrayBuffer): ArrayBuffer {
  return run(input);
}
