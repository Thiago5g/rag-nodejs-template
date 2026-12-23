import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrations.js';
import { DocumentStore } from '../src/store/document-store.js';
import { createTestDatabase } from './helpers/database.js';

let db: Database;
let store: DocumentStore;

/** A unit vector at `degrees` from the x axis: similarity is easy to reason about. */
const at = (degrees: number) => {
  const radians = (degrees * Math.PI) / 180;
  return [Math.cos(radians), Math.sin(radians), 0];
};

async function save(
  source: string,
  content: string,
  embedding: number[],
  metadata: Record<string, unknown> = {},
  target = store,
) {
  await target.saveDocument({
    source,
    title: source,
    metadata,
    contentHash: content,
    chunks: [{ content, chunkIndex: 0, metadata, embedding }],
  });
}

beforeAll(async () => {
  db = await createTestDatabase();
  await runMigrations(db);
  store = new DocumentStore(db, 'test-model', 3);
  await store.ensureVectorIndex();
});

afterAll(() => db.close());
beforeEach(() => db.exec('TRUNCATE documents CASCADE'));

describe('search', () => {
  beforeEach(async () => {
    await save('near', 'Reset a forgotten password from the login page', at(5), {
      type: 'markdown',
    });
    await save('middle', 'Error PAY-4012 means that the card was declined', at(40), {
      type: 'pdf',
    });
    await save('far', 'Invoices are issued on the first day of the month', at(80), { type: 'pdf' });
  });

  it('vector mode ranks by cosine similarity', async () => {
    const results = await store.search({ mode: 'vector', embedding: at(0), topK: 3 });
    expect(results.map((r) => r.source)).toEqual(['near', 'middle', 'far']);
    expect(results[0].score).toBeCloseTo(Math.cos((5 * Math.PI) / 180), 4);
  });

  it('text mode finds exact identifiers in a natural-language question', async () => {
    const results = await store.search({
      mode: 'text',
      text: 'What should I do about error PAY-4012?',
      topK: 3,
    });
    expect(results[0].source).toBe('middle');
  });

  it('text mode gives rare terms more weight than common ones', async () => {
    for (let i = 0; i < 5; i++) await save(`common-${i}`, 'payment payment payment failed', at(90));
    await save('rare', 'payment chargeback', at(90));
    const results = await store.search({
      mode: 'text',
      text: 'failed payment chargeback',
      topK: 9,
    });
    expect(results[0].source).toBe('rare');
    expect(results).toHaveLength(6);
  });

  it('computes BM25', async () => {
    const [result] = await store.search({ mode: 'text', text: 'declined', topK: 1 });
    // One of three chunks has the term, once. Lengths in distinct words, without stopwords.
    const idf = Math.log(1 + (3 - 1 + 0.5) / (1 + 0.5));
    const { rows } = await db.query<{ length: number; average: number }>(
      `SELECT (SELECT text_length FROM chunks WHERE content LIKE '%declined%') AS length,
              AVG(text_length)::float8 AS average FROM chunks`,
    );
    const { length, average } = rows[0];
    expect(result.score).toBeCloseTo(
      (idf * 2.2) / (1 + 1.2 * (0.25 + (0.75 * length) / average)),
      6,
    );
  });

  it('text mode returns nothing when no term matches', async () => {
    expect(await store.search({ mode: 'text', text: 'kubernetes the', topK: 3 })).toEqual([]);
    expect(await store.search({ mode: 'text', text: 'the of', topK: 3 })).toEqual([]);
  });

  it('hybrid mode sums the reciprocal ranks of both searches', async () => {
    const results = await store.search({
      mode: 'hybrid',
      embedding: at(0),
      text: 'PAY-4012',
      topK: 3,
    });
    // Second by vector and first by text beats first by vector alone.
    expect(results.map((r) => [r.source, r.vectorRank, r.textRank])).toEqual([
      ['middle', 2, 1],
      ['near', 1, null],
      ['far', 3, null],
    ]);
    expect(results[0].score).toBeCloseTo(1 / 62 + 1 / 61, 10);
    expect(results[1].score).toBeCloseTo(1 / 61, 10);
  });

  it.each(['vector', 'text', 'hybrid'] as const)('%s mode filters by metadata', async (mode) => {
    const results = await store.search({
      mode,
      embedding: at(0),
      text: 'password card invoices',
      topK: 3,
      filter: { type: 'pdf' },
    });
    expect(results.map((r) => r.source).sort()).toEqual(['far', 'middle']);
  });

  it('treats quotes and SQL in the input as text', async () => {
    const text = `'; DROP TABLE chunks; -- "quoted" & | ! :*`;
    await expect(store.search({ mode: 'text', text, topK: 3 })).resolves.toEqual([]);
    expect((await store.getStats()).chunks).toBe(3);
  });
});

it('answers from the HNSW and the full-text indexes, not from a table scan', async () => {
  await store.saveDocument({
    source: 'bulk',
    title: 'bulk',
    metadata: {},
    contentHash: 'bulk',
    chunks: Array.from({ length: 3000 }, (_, i) => ({
      content: `filler text number ${i}`,
      chunkIndex: i,
      metadata: {},
      embedding: at(i / 40),
    })),
  });
  await db.exec('ANALYZE chunks');

  const plan = await store.explainSearch({
    mode: 'hybrid',
    embedding: at(0),
    text: 'number 1234',
    topK: 3,
  });
  expect(plan).toMatch(/Index Scan using chunks_hnsw_/);
  expect(plan).toContain('Bitmap Index Scan on chunks_search_vector_idx');
});

it('fills topK even when the filter discards the nearest neighbours', async () => {
  // 300 closer chunks fail the filter: more than one HNSW scan returns.
  await store.saveDocument({
    source: 'noise',
    title: 'noise',
    metadata: {},
    contentHash: 'noise',
    chunks: Array.from({ length: 300 }, (_, i) => ({
      content: `noise ${i}`,
      chunkIndex: i,
      metadata: { type: 'noise' },
      embedding: at(i / 100),
    })),
  });
  for (let i = 0; i < 5; i++) await save(`rare-${i}`, `rare ${i}`, at(60 + i), { type: 'rare' });

  const results = await store.search({
    mode: 'vector',
    embedding: at(0),
    topK: 5,
    filter: { type: 'rare' },
  });
  expect(results).toHaveLength(5);
});

it('keeps embedding models apart, even with different dimensions', async () => {
  const other = new DocumentStore(db, "other'model", 2);
  await other.ensureVectorIndex();
  await save('doc', 'three dimensions', at(0));
  await save('doc', 'two dimensions', [1, 0], {}, other);

  const search = { mode: 'vector', topK: 5 } as const;
  const contents = async (s: DocumentStore, embedding: number[]) =>
    (await s.search({ ...search, embedding })).map((r) => r.content);

  expect(await contents(store, at(0))).toEqual(['three dimensions']);
  expect(await contents(other, [1, 0])).toEqual(['two dimensions']);
});

it('replaces the chunks of a document that is saved again', async () => {
  await save('doc', 'old text', at(0));
  await save('doc', 'new text', at(10));
  expect(await store.getStats()).toEqual({ documents: 1, chunks: 1 });
  expect(await store.getContentHash('doc')).toBe('new text');
});

it('rejects vectors of the wrong size with a message that says what to do', async () => {
  await expect(save('doc', 'text', [1, 0])).rejects.toThrow('Set EMBEDDING_DIMENSIONS');
});
