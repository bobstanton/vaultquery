import { DOMParser, XMLSerializer, onErrorStopParsing } from '@xmldom/xmldom';
import type { ImagePatch } from './ImageWriteStaging';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const NS = {
  dc: 'http://purl.org/dc/elements/1.1/',
  xmp: 'http://ns.adobe.com/xap/1.0/',
  photoshop: 'http://ns.adobe.com/photoshop/1.0/',
  Iptc4xmpCore: 'http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/',
};
const FIELDS = {
  title: ['dc', 'title', 'Alt'], description: ['dc', 'description', 'Alt'],
  copyright: ['dc', 'rights', 'Alt'], creator: ['dc', 'creator', 'Seq'], keywords: ['dc', 'subject', 'Bag'],
  rating: ['xmp', 'Rating'], label: ['xmp', 'Label'], city: ['photoshop', 'City'],
  state: ['photoshop', 'State'], country: ['photoshop', 'Country'], sublocation: ['Iptc4xmpCore', 'Location'],
} as const;

export function isXmpField(key: string): key is keyof typeof FIELDS {
  return Object.prototype.hasOwnProperty.call(FIELDS, key);
}

function updatePacket(xml: string, patch: ImagePatch, normalized: boolean): string {
  if (/<!DOCTYPE|HasExtendedXMP/i.test(xml)) throw new Error('Unsupported XMP packet.');
  const doc = new DOMParser({ onError: onErrorStopParsing }).parseFromString(xml, 'application/xml');
  const roots = doc.getElementsByTagNameNS(RDF, 'RDF');
  const root = roots.item(0);

  if (!root || roots.length !== 1) throw new Error('Invalid XMP packet.');
  const descriptions = Array.from(root.getElementsByTagNameNS(RDF, 'Description'))
    .filter(node => node.parentNode === root && !node.getAttributeNS(RDF, 'about'));
  const target = descriptions[0];

  if (!target) throw new Error('Missing XMP description.');

  for (const [key, value] of Object.entries(patch)) {
    if (!isXmpField(key)) continue;
    const field = FIELDS[key];
    const [prefix, name] = field, ns = NS[prefix];
    const kind = field.length === 3 ? field[2] : undefined;

    for (const node of descriptions) {
      if (normalized && key === 'rating') {
        const microsoft = 'http://ns.microsoft.com/photo/1.0';

        if (node.hasAttributeNS(microsoft, 'Rating')) node.removeAttributeNS(microsoft, 'Rating');

        for (const item of Array.from(node.getElementsByTagNameNS(microsoft, 'Rating'))) {
          if (item.parentNode === node) node.removeChild(item);
        }
      }

      if (node.hasAttributeNS(ns, name)) node.removeAttributeNS(ns, name);

      for (const old of Array.from(node.getElementsByTagNameNS(ns, name))) {
        if (old.parentNode !== node) continue;
        if (kind === 'Alt' && old.getElementsByTagNameNS(RDF, 'li').length > 1) throw new Error(`Multiple translations for ${key}.`);
        node.removeChild(old);
      }
    }

    if (value === null) continue;
    const property = doc.createElementNS(ns, `${prefix}:${name}`);

    target.appendChild(property);
    if (kind) {
      const container = doc.createElementNS(RDF, 'rdf:' + kind);
      const values: unknown = key === 'keywords' ? JSON.parse(String(value)) : [value];

      if (!Array.isArray(values) || !values.length) throw new Error('Keywords require a JSON array of strings.');
      property.appendChild(container);

      for (const item of values) {
        if (typeof item !== 'string' || !item.trim()) throw new Error('Expected nonempty text.');
        const li = doc.createElementNS(RDF, 'rdf:li');

        if (kind === 'Alt') li.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:lang', 'x-default');
        li.textContent = item;
        container.appendChild(li);
      }
    } else property.textContent = String(value);
  }

  return new XMLSerializer().serializeToString(doc);
}

export function editJpegXmp(input: ArrayBuffer, patch: ImagePatch, normalized: boolean): ArrayBuffer {
  const bytes = new Uint8Array(input), encoder = new TextEncoder();
  const header = 'http://ns.adobe.com/xap/1.0/\0';
  const signature = encoder.encode(header);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let xml = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="${RDF}"><rdf:Description rdf:about=""/></rdf:RDF></x:xmpmeta>`;
  let start = 2, end = 2, found = false;

  if (bytes[0] !== 255 || bytes[1] !== 216) throw new Error('XMP edits require JPEG images.');

  for (let i = 2; ; ) {
    if (bytes[i] !== 255) throw new Error('Invalid JPEG header.');
    const marker = bytes[i + 1];

    if (marker === 218) break;
    const length = bytes[i + 2] * 256 + bytes[i + 3], next = i + length + 2;

    if (!(length >= 2 && next <= bytes.length)) throw new Error('Invalid JPEG segment.');

    if (marker === 226 && bytes[i + 4] === 77 && bytes[i + 5] === 80 && bytes[i + 6] === 70) {
      throw new Error('Cannot edit XMP in a multi-picture JPEG.');
    }

    if (marker === 225 && header.length <= length - 2 && signature.every((c, j) => bytes[i + 4 + j] === c)) {
      if (found) throw new Error('Multiple XMP packets.');
      xml = decoder.decode(bytes.subarray(i + 4 + header.length, next));
      found = true;
      start = i; end = next;
    } else if (!found && (marker === 224 || marker === 225)) start = end = next;
    i = next;
  }

  const data = encoder.encode(header + updatePacket(xml, patch, normalized));
  const length = data.length + 2;

  if (length > 65535) throw new Error('XMP packet exceeds the JPEG segment limit.');
  const output = new Uint8Array(bytes.length - (end - start) + length + 2);

  output.set(bytes.subarray(0, start));
  output.set([255, 225, length >> 8, length & 255], start);
  output.set(data, start + 4);
  output.set(bytes.subarray(end), start + length + 2);

  return output.buffer;
}
