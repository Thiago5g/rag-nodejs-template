import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Runtime } from '../src/runtime.js';
import { createTestRuntime } from './helpers/runtime.js';

let dir: string;
let runtime: Runtime;
const file = (name: string, content: string) => {
  const filePath = path.join(dir, name);
  writeFileSync(filePath, content);
  return filePath;
};
const statuses = async (...files: string[]) =>
  (await runtime.pipeline.ingestFiles(files)).map((r) => r.status);

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'rag-pipeline-'));
  runtime = await createTestRuntime();
});
afterEach(async () => {
  await runtime.close();
  rmSync(dir, { recursive: true });
});

it('processes a file again only when it changed', async () => {
  const guide = file('guide.md', '# Guide\n\nFirst version.');
  expect(await statuses(guide)).toEqual(['created']);
  expect(await statuses(guide)).toEqual(['unchanged']);

  file('guide.md', '# Guide\n\nSecond version.');
  expect(await statuses(guide)).toEqual(['updated']);
  expect(await runtime.store.getStats()).toEqual({ documents: 1, chunks: 1 });
});

it('continues after a file that cannot be read', async () => {
  const broken = file('broken.pdf', 'not a pdf');
  const blank = file('blank.txt', '   ');
  const good = file('good.txt', 'Good.');
  expect(await statuses(broken, blank, good)).toEqual(['failed', 'empty', 'created']);
});

it('makes document metadata available to search filters', async () => {
  await statuses(file('a.md', '# A\n\nshared words'), file('b.txt', 'shared words'));
  const { results } = await runtime.rag.search('shared words', { filter: { type: 'text' } });
  expect(results.map((r) => r.title)).toEqual(['b.txt']);
});
