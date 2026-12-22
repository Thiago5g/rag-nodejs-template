import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface LoadedDocument {
  content: string;
  /** Path relative to the working directory, with `/` on every platform. */
  source: string;
  title: string;
  metadata: Record<string, unknown>;
}

const SUPPORTED_EXTENSIONS = new Set(['.txt', '.text', '.md', '.mdx', '.pdf']);
const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

export function isSupportedFile(filePath: string): boolean {
  return SUPPORTED_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/** List supported files under a directory, skipping hidden folders and node_modules. */
export function listFiles(dirPath: string): string[] {
  return readdirSync(dirPath, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const skip = entry.name.startsWith('.') || entry.name === 'node_modules';
        return skip ? [] : listFiles(fullPath);
      }
      return entry.isFile() && isSupportedFile(entry.name) ? [fullPath] : [];
    });
}

export async function loadFile(filePath: string): Promise<LoadedDocument> {
  const extension = path.extname(filePath).toLowerCase();
  const source = path.relative(process.cwd(), path.resolve(filePath)).replaceAll('\\', '/');
  const buffer = await readFile(filePath);

  if (extension === '.pdf') {
    const { extractText } = await import('unpdf');
    const { text, totalPages } = await extractText(new Uint8Array(buffer), { mergePages: true });
    return {
      content: text,
      source,
      title: path.basename(filePath, path.extname(filePath)),
      metadata: { type: 'pdf', extension, pages: totalPages },
    };
  }

  const raw = buffer.toString('utf-8');
  if (extension === '.md' || extension === '.mdx') {
    const content = raw.replace(FRONT_MATTER, '');
    const heading = content.match(/^#\s+(.+?)\s*$/m)?.[1];
    return {
      content,
      source,
      title: heading ?? path.basename(filePath, path.extname(filePath)),
      metadata: { type: 'markdown', extension },
    };
  }

  return {
    content: raw,
    source,
    title: path.basename(filePath),
    metadata: { type: 'text', extension },
  };
}
