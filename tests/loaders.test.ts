import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listFiles, loadFile } from '../src/ingestion/loaders.js';

let dir: string;
const write = (name: string, content: string) => writeFileSync(path.join(dir, name), content);

/** The smallest PDF with one line of text. */
function minimalPdf(line: string): string {
  const stream = `BT /F1 12 Tf 20 100 Td (${line}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  return `${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
}

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'rag-loaders-'));
  mkdirSync(path.join(dir, 'nested'));
  mkdirSync(path.join(dir, '.hidden'));
  write('plain.txt', 'Plain text.');
  write('unix.md', '---\ntitle: Ignored\n---\n# Heading\n\nBody.');
  write('windows.md', '---\r\ntitle: Ignored\r\n---\r\n# Heading\r\n\r\nBody.');
  write('data.json', '{}');
  write('report.pdf', minimalPdf('Quarterly revenue report'));
  write('nested/deep.txt', 'Deep.');
  write('.hidden/secret.txt', 'Hidden.');
});

afterAll(() => rmSync(dir, { recursive: true }));

describe('listFiles', () => {
  it('finds supported files recursively and skips hidden folders', () => {
    const names = listFiles(dir).map((f) => path.relative(dir, f).replaceAll('\\', '/'));
    expect(names.sort()).toEqual([
      'nested/deep.txt',
      'plain.txt',
      'report.pdf',
      'unix.md',
      'windows.md',
    ]);
  });
});

describe('loadFile', () => {
  it.each(['unix.md', 'windows.md'])('strips front matter and reads the title (%s)', async (f) => {
    const doc = await loadFile(path.join(dir, f));
    expect(doc.content).not.toContain('Ignored');
    expect(doc.title).toBe('Heading');
    expect(doc.metadata.type).toBe('markdown');
  });

  it('extracts text from a PDF', async () => {
    const doc = await loadFile(path.join(dir, 'report.pdf'));
    expect(doc.content).toContain('Quarterly revenue report');
    expect(doc.metadata).toMatchObject({ type: 'pdf', pages: 1 });
  });

  it('stores sources relative to the working directory, with forward slashes', async () => {
    expect((await loadFile('sample-docs/architecture.md')).source).toBe(
      'sample-docs/architecture.md',
    );
  });
});
