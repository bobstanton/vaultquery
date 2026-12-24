export interface MarkdownCodeFence {
  language: string;
  source: string;
  blockIndex: number;
  start: number;
  end: number;
}

export interface FenceLine {
  marker: string;
  language: string;
}

const FENCE_LINE = /^[ \t]*(`{3,}|~{3,})([^\r\n]*)/m;

function fenceLanguage(info: string): string {
  return info.trim().split(/\s+/, 1)[0];
}

export function parseFenceLine(line: string): FenceLine | undefined {
  const match = FENCE_LINE.exec(line);

  return match ? { marker: match[1], language: fenceLanguage(match[2]) } : undefined;
}

interface OpeningFence extends FenceLine {
  start: number;
  bodyStart: number;
}

export function* markdownFences(content: string, includeUnclosed = false) {
  const regex = new RegExp(FENCE_LINE.source, 'gm');
  let opening: OpeningFence | undefined;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(content)) !== null) {
    const [, marker, info] = match;

    if (!opening) {
      opening = { marker, language: fenceLanguage(info), start: match.index, bodyStart: regex.lastIndex };
      continue;
    }

    if (marker[0] !== opening.marker[0] || marker.length < opening.marker.length || info.trim()) continue;

    yield { ...opening, bodyEnd: match.index, end: regex.lastIndex };
    opening = undefined;
  }

  if (opening && includeUnclosed) yield { ...opening, bodyEnd: content.length, end: undefined };
}

export function scanMarkdownCodeFences(content: string): MarkdownCodeFence[] {
  const blocks: MarkdownCodeFence[] = [];

  for (const { language, start, bodyStart, bodyEnd, end } of markdownFences(content)) {
    if (end === undefined) continue;
    blocks.push({ language, source: content.slice(bodyStart, bodyEnd).trim(), blockIndex: blocks.length, start, end });
  }

  return blocks;
}

export function findCodeBlockRanges(text: string): Array<[number, number]> {
  return scanMarkdownCodeFences(text).map((block): [number, number] => [block.start, block.end]);
}

export function isInsideCodeBlock(pos: number, ranges: Array<[number, number]>): boolean {
  for (const [start, end] of ranges) {
    if (pos >= start && pos < end) {
      return true;
    }
  }

  return false;
}
