import { updateExif } from './ExifKit';
import { TAG_FIELDS, type TagValues } from './ImageTagWrites';
import type { NormalizedImage } from './ImageMetadataNormalizer';
import { parseImagePrefix } from './ImageMetadataParser';
import type { ImageFacts } from './ImageTypes';
import type { ImageChange, ImagePatch } from './ImageWriteStaging';
import { editJpegXmp, isXmpField } from './JpegXmp';

function validate(key: string, value: string | number): void {
  if (typeof value === 'string' && (!value.trim() || Array.from(value).some(c => c < ' ' && !'\n\t\r'.includes(c)))) throw new Error(`Invalid ${key} text.`);

  if (key === 'captured_local') {
    const iso = String(value).replace(' ', 'T') + '.000Z';

    if (!Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString() !== iso) throw new Error('Expected YYYY-MM-DD HH:MM:SS.');
  }

  if (key === 'captured_offset' && !/^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(String(value))) throw new Error('Invalid UTC offset.');
  if (key === 'orientation' && !/^[1-8]$/.test(String(value))) throw new Error('Orientation must be 1 to 8.');
  if (key === 'rating' && !/^[0-5]$/.test(String(value))) throw new Error('Rating must be 0 to 5.');
  if (key === 'gps_direction' && !(typeof value === 'number' && value >= 0 && value < 360)) throw new Error('Invalid GPS direction.');
  if (key === 'gps_direction_ref' && value !== 'T' && value !== 'M') throw new Error('GPS direction reference must be T or M.');
}

function checkFields(facts: ImageFacts, patch: ImagePatch, message: string): void {
  for (const [key, value] of Object.entries(patch)) {
    const actual: unknown = Reflect.get(facts, key);

    if (actual === value) continue;
    if (typeof actual === 'number' && typeof value === 'number' && Math.abs(actual - value) < 0.000001 && (actual !== 0 || value === 0)) continue;

    throw new Error(`${message}: ${key}`);
  }
}

function checkTags(image: NormalizedImage, values: TagValues): void {
  const metadata: unknown = JSON.parse(image.metadata ?? '{}');

  for (const [key, expected] of Object.entries(values)) {
    const [section, tag] = key.split('.');
    const group: unknown = metadata && typeof metadata === 'object' ? Reflect.get(metadata, section) : null;
    const actual: unknown = group && typeof group === 'object' ? Reflect.get(group, tag) ?? null : null;

    if (actual === expected) continue;
    if ((typeof actual === 'string' || typeof actual === 'number') && expected !== null && String(actual) === String(expected)) continue;
    if (typeof actual === 'number' && typeof expected === 'number' && Math.abs(actual - expected) < 0.000001) continue;

    throw new Error(`Image tag does not match the requested value: ${key}`);
  }
}

function splitTags(values: TagValues): { exif: ImagePatch; xmp: ImagePatch } {
  const exif: ImagePatch = {}, xmp: ImagePatch = {};

  for (const [key, value] of Object.entries(values)) {
    const field = TAG_FIELDS.get(key);

    if (!field) throw new Error(`Unsupported image tag: ${key}`);
    if (key.startsWith('xmp.')) xmp[field] = value;
    else if (field === 'captured_local' && typeof value === 'string') {
      exif[field] = value.replace(/^(\d{4}):(\d{2}):(\d{2}) /, '$1-$2-$3 ');
    } else exif[field] = value;
  }

  return { exif, xmp };
}

function readImage(buffer: ArrayBuffer, extension: string): NormalizedImage {
  const result = parseImagePrefix(buffer, extension, buffer.byteLength);

  if (!result.normalized || result.status === 'unsupported' || result.status === 'read_error') throw new Error(result.error ?? 'Cannot read image.');

  return result.normalized;
}

export function editImage(buffer: ArrayBuffer, extension: string, change: ImageChange): ArrayBuffer {
  if (!/^(jpe?g|jpe|jfif|png|webp|heic|heif|hif|avif|jxl|orf|tiff?)$/i.test(extension)) throw new Error('Unsupported image format for editing.');
  const jpeg = /^(jpe?g|jpe|jfif)$/i.test(extension);

  if (jpeg) {
    const bytes = new Uint8Array(buffer);

    if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) {
      throw new Error('Incomplete JPEG or unsupported trailing data.');
    }
  }

  const input = readImage(buffer, extension);
  const { facts } = input;
  const edits: string[] = [];
  const { exif: patch, xmp }: { exif: ImagePatch; xmp: ImagePatch } = change.tags ? splitTags(change.after) : { exif: change.after, xmp: {} };

  if (change.tags) checkTags(input, change.before);
  else checkFields(facts, change.before, 'Image changed since indexing');

  if ('latitude' in patch || 'longitude' in patch) {
    const { latitude, longitude } = { ...facts, ...patch };

    if (latitude === null && longitude === null) edits.push('coordinates', '');
    else if (typeof latitude === 'number' && typeof longitude === 'number' && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) {
      edits.push('coordinates', `${latitude},${longitude}`);
    } else throw new Error('Set or clear both coordinates. Latitude must be within +/-90 and longitude within +/-180.');
  }

  for (const [key, value] of Object.entries(patch)) {
    if (key === 'latitude' || key === 'longitude') continue;
    if (value !== null) validate(key, value);

    if (!change.tags && isXmpField(key) && (jpeg || !['creator', 'description', 'copyright'].includes(key))) {
      xmp[key] = value;
      continue;
    }

    const text = String(value ?? '');

    edits.push(key, key === 'captured_local' ? text.replace(/-/g, ':') : text);
  }

  let output = edits.length ? updateExif(buffer, edits) : buffer;

  if (Object.keys(xmp).length) {
    for (const [key, value] of Object.entries(xmp)) if (value !== null) validate(key, value);
    output = editJpegXmp(output, xmp, !change.tags);
  }

  const result = readImage(output, extension);
  const verified = result.facts;

  if (change.tags) checkTags(result, change.after);
  else checkFields(verified, patch, 'Image could not store the requested value');

  for (const key of ['width', 'height', 'format'] as const) {
    if (verified[key] !== facts[key]) throw new Error('Image dimensions or format changed.');
  }

  return output;
}
