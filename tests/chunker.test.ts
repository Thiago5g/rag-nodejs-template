import { describe, expect, it } from 'vitest';
import { chunkMarkdown, chunkText } from '../src/ingestion/chunker.js';

const prose = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} has a few words.`);
const text = [
  prose.slice(0, 10).join(' '),
  prose.slice(10, 12).join(' '),
  prose.slice(12).join(' '),
].join('\n\n');

describe('chunkText', () => {
  it.each([100, 200, 500, 1500])('never exceeds chunkSize (%i)', (chunkSize) => {
    const chunks = chunkText(text, { chunkSize, chunkOverlap: 40 });
    expect(Math.max(...chunks.map((c) => c.content.length))).toBeLessThanOrEqual(chunkSize);
  });

  it('reports offsets that point back at the original text', () => {
    for (const { content, metadata } of chunkText(text, { chunkSize: 200, chunkOverlap: 40 })) {
      expect(text.slice(metadata.startChar, metadata.endChar)).toBe(content);
    }
  });

  it('loses nothing but whitespace between chunks', () => {
    const chunks = chunkText(text, { chunkSize: 200, chunkOverlap: 0 });
    const strip = (s: string) => s.replace(/\s/g, '');
    expect(strip(chunks.map((c) => c.content).join(''))).toBe(strip(text));
  });

  it('repeats the end of a chunk at the start of the next', () => {
    const chunks = chunkText(text, { chunkSize: 200, chunkOverlap: 80 });
    const [first, second] = chunks.map((c) => c.metadata);
    expect(second.startChar).toBeLessThan(first.endChar);
    expect(first.endChar - second.startChar).toBeLessThanOrEqual(80);
  });

  it('prefers paragraph boundaries', () => {
    const chunks = chunkText('First paragraph.\n\nSecond paragraph.', {
      chunkSize: 25,
      chunkOverlap: 0,
    });
    expect(chunks.map((c) => c.content)).toEqual(['First paragraph.', 'Second paragraph.']);
  });

  it('cuts text that has no separators', () => {
    const chunks = chunkText('x'.repeat(250), { chunkSize: 100, chunkOverlap: 0 });
    expect(chunks.map((c) => c.content.length)).toEqual([100, 100, 50]);
  });

  it('returns nothing for blank text', () => {
    expect(chunkText(' \n\n ', { chunkSize: 100, chunkOverlap: 0 })).toEqual([]);
  });
});

describe('chunkMarkdown', () => {
  const markdown = [
    '# Guide',
    '## Install',
    '```sh\n# not a heading\nnpm install\n```',
    '### Windows',
    'Use WSL.',
    '## Usage',
    'Run it.',
  ].join('\n\n');
  const options = { chunkSize: 1000, chunkOverlap: 100 };

  it('keeps each section in its own chunk, with the headings above it', () => {
    const chunks = chunkMarkdown(markdown, options);
    expect(chunks.map((c) => c.headings)).toEqual([
      ['Guide', 'Install'],
      ['Guide', 'Install', 'Windows'],
      ['Guide', 'Usage'],
    ]);
    expect(chunks[0].content).toContain('# not a heading');
    expect(chunks.map((c) => c.index)).toEqual([0, 1, 2]);
  });

  it('gives the same sections for Windows line endings', () => {
    const headings = (t: string) => chunkMarkdown(t, options).map((c) => c.headings);
    expect(headings(markdown.replaceAll('\n', '\r\n'))).toEqual(headings(markdown));
  });

  it('reports offsets in the whole document, and splits long sections', () => {
    const long = `# Title\n\nIntro.\n\n## Long\n\n${text}`;
    const chunks = chunkMarkdown(long, { chunkSize: 200, chunkOverlap: 40 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const { content, metadata } of chunks) {
      expect(long.slice(metadata.startChar, metadata.endChar)).toBe(content);
      expect(content.length).toBeLessThanOrEqual(200);
    }
  });

  it('handles text before the first heading and text with no headings', () => {
    expect(chunkMarkdown('Hello.\n\n# A\n\nB.', options).map((c) => c.headings)).toEqual([
      [],
      ['A'],
    ]);
    expect(chunkMarkdown('Just text.', options)).toHaveLength(1);
    expect(chunkMarkdown('', options)).toEqual([]);
  });
});
