export interface ChunkOptions {
  /** Maximum characters per chunk. */
  chunkSize: number;
  /** Characters repeated from the end of one chunk at the start of the next (at most). */
  chunkOverlap: number;
  separators?: string[];
}

export interface Chunk {
  content: string;
  index: number;
  /** `text.slice(startChar, endChar) === content`, so a citation can point at the original text. */
  metadata: { startChar: number; endChar: number; length: number };
  /** Markdown headings above this chunk, outermost first. */
  headings?: string[];
}

interface Span {
  start: number;
  end: number;
}

const DEFAULT_SEPARATORS = ['\n\n', '\n', '. ', ' ', ''];

/**
 * Recursive character splitter: cut at paragraphs, then lines, sentences and
 * words, using a finer separator only where a piece is still too large.
 *
 * Works on offsets instead of strings, so no text is invented or lost.
 */
export function chunkText(text: string, options: ChunkOptions): Chunk[] {
  const { chunkSize, chunkOverlap, separators = DEFAULT_SEPARATORS } = options;
  if (chunkOverlap >= chunkSize) {
    throw new Error('chunkOverlap must be smaller than chunkSize');
  }

  const pieces = split(text, { start: 0, end: text.length }, separators, chunkSize);
  const chunks: Chunk[] = [];

  for (const span of merge(pieces, chunkSize, chunkOverlap)) {
    const { start, end } = trimSpan(text, span);
    if (start === end) continue;
    chunks.push({
      content: text.slice(start, end),
      index: chunks.length,
      metadata: { startChar: start, endChar: end, length: end - start },
    });
  }
  return chunks;
}

/**
 * Split Markdown at its headings, then split each section that is too long.
 * A chunk never mixes sections, so its embedding describes a single topic.
 */
export function chunkMarkdown(text: string, options: ChunkOptions): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of splitSections(text)) {
    for (const chunk of chunkText(text.slice(section.start, section.end), options)) {
      const { startChar, endChar, length } = chunk.metadata;
      chunks.push({
        content: chunk.content,
        index: chunks.length,
        metadata: {
          startChar: section.start + startChar,
          endChar: section.start + endChar,
          length,
        },
        headings: section.headings,
      });
    }
  }
  return chunks;
}

function splitSections(text: string): (Span & { headings: string[] })[] {
  const sections: (Span & { headings: string[] })[] = [];
  const path: { level: number; title: string }[] = [];
  let start = 0;
  let hasBody = false;
  let fence: string | null = null;

  const closeSection = (end: number) => {
    // A heading with nothing below it says nothing: it only lives on in `headings`.
    if (hasBody) sections.push({ start, end, headings: path.map((h) => h.title) });
    start = end;
    hasBody = false;
  };

  // Not `.*`: the dot does not match the \r of Windows line endings.
  for (const match of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    const line = match[0].trim();
    // A "# comment" inside a code block is not a heading.
    const marker = line.match(/^(`{3,}|~{3,})/)?.[1];
    if (marker && fence === null) fence = marker;
    else if (marker && fence !== null && line === marker && marker.startsWith(fence)) fence = null;

    const heading = fence === null ? line.match(/^(#{1,6})\s+(.+)$/) : null;
    if (!heading) {
      if (line) hasBody = true;
      continue;
    }
    closeSection(match.index);
    const level = heading[1].length;
    while (path.length > 0 && path[path.length - 1].level >= level) path.pop();
    path.push({ level, title: heading[2] });
  }
  closeSection(text.length);
  return sections;
}

/** Split a span into contiguous pieces no longer than `maxLength`. */
function split(text: string, span: Span, separators: string[], maxLength: number): Span[] {
  if (span.end - span.start <= maxLength) return [span];

  const [separator, ...finer] = separators;
  if (!separator) {
    const pieces: Span[] = [];
    for (let start = span.start; start < span.end; start += maxLength) {
      pieces.push({ start, end: Math.min(start + maxLength, span.end) });
    }
    return pieces;
  }

  const pieces: Span[] = [];
  let start = span.start;
  while (start < span.end) {
    const found = text.indexOf(separator, start);
    const end = found === -1 ? span.end : Math.min(found + separator.length, span.end);
    pieces.push(...split(text, { start, end }, finer, maxLength));
    start = end;
  }
  return pieces;
}

/** Greedily join neighbouring pieces up to `chunkSize`, stepping back up to `chunkOverlap`. */
function merge(pieces: Span[], chunkSize: number, chunkOverlap: number): Span[] {
  const merged: Span[] = [];
  let first = 0;

  for (let i = 0; i < pieces.length; i++) {
    if (pieces[i].end - pieces[first].start <= chunkSize) continue;

    const end = pieces[i - 1].end;
    merged.push({ start: pieces[first].start, end });

    // Drop pieces from the front until the overlap fits and there is room for the next piece.
    while (
      first < i &&
      (end - pieces[first].start > chunkOverlap || pieces[i].end - pieces[first].start > chunkSize)
    ) {
      first++;
    }
  }

  if (pieces.length > 0) {
    merged.push({ start: pieces[first].start, end: pieces[pieces.length - 1].end });
  }
  return merged;
}

function trimSpan(text: string, { start, end }: Span): Span {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return { start, end };
}
