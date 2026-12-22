/**
 * Evaluates search on SciFact, a public benchmark: 300 scientific claims and
 * 5,183 abstracts (https://github.com/allenai/scifact, in the BEIR format).
 *
 *   npm run eval:scifact
 *
 * Downloads about 8 MB and computes embeddings on the first run; both are
 * cached in .cache/. Set TEST_DATABASE_URL to use a PostgreSQL server
 * instead of PGlite.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadConfig, loadEnvFile } from '../src/config.js';
import { runMigrations } from '../src/db/migrations.js';
import { createEmbeddings } from '../src/runtime.js';
import { DocumentStore, type SearchMode } from '../src/store/document-store.js';
import { createTestDatabase } from '../tests/helpers/database.js';
import { mean, median, ndcgAt, recallAt, reciprocalRankAt, round } from './metrics.js';
import { saveReport } from './report.js';

const DATASET =
  'https://huggingface.co/datasets/mteb/scifact/resolve/cf10ab6856b15b0e670ef8ae5dae4e266c12d035';
const CACHE = '.cache/scifact';
const K = 10;

interface Entry {
  _id: string;
  title?: string;
  text: string;
}

async function download(name: string): Promise<string> {
  const file = `${CACHE}/${name.replace('/', '-')}`;
  if (!existsSync(file)) {
    const response = await fetch(`${DATASET}/${name}`);
    if (!response.ok) throw new Error(`Could not download ${name}: HTTP ${response.status}`);
    writeFileSync(file, await response.text());
  }
  return readFileSync(file, 'utf-8');
}

const parseJsonl = (text: string) =>
  text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Entry);

mkdirSync(CACHE, { recursive: true });
loadEnvFile();
const config = loadConfig({ ...process.env, DATABASE_URL: 'postgresql://unused' });
const embeddings = createEmbeddings(config);

const corpus = parseJsonl(await download('corpus.jsonl'));
const relevantByQuery = new Map<string, Set<string>>();
for (const line of (await download('qrels/test.tsv')).trim().split('\n').slice(1)) {
  const [query, doc, score] = line.trim().split('\t');
  if (Number(score) > 0) {
    relevantByQuery.set(query, (relevantByQuery.get(query) ?? new Set()).add(doc));
  }
}
const queries = parseJsonl(await download('queries.jsonl')).filter((q) =>
  relevantByQuery.has(q._id),
);

// ─── Index ───────────────────────────────────────────────
const texts = corpus.map((d) => `${d.title}\n\n${d.text}`);
const vectors = await embedCorpus(texts);

const db = await createTestDatabase();
await runMigrations(db);
const store = new DocumentStore(db, embeddings.model, embeddings.dimensions);
await store.ensureVectorIndex();
for (const [i, doc] of corpus.entries()) {
  await store.saveDocument({
    source: doc._id,
    title: doc.title ?? '',
    metadata: {},
    contentHash: doc._id,
    chunks: [{ content: texts[i], chunkIndex: 0, metadata: {}, embedding: vectors[i] }],
  });
}
// What autovacuum does some time after a bulk load: planner statistics and a compact text index.
await db.exec('VACUUM ANALYZE');
console.log(`${corpus.length} documents, ${queries.length} queries, ${embeddings.model}\n`);

// ─── Search ──────────────────────────────────────────────
const queryVectors: number[][] = [];
for (const q of queries) queryVectors.push((await embeddings.embedQuery(q.text)).vector);

type Search = (text: string, embedding: number[]) => Promise<string[]>;

const searchStore =
  (mode: SearchMode, topK = K): Search =>
  async (text, embedding) =>
    (await store.search({ mode, text, embedding, topK })).map((r) => r.source);

/** Baseline: the ranking built into PostgreSQL, as in the hybrid search example of pgvector. */
const tsRankCd =
  (topK = K): Search =>
  async (text) => {
    const { rows } = await db.query<{ source: string }>(
      `SELECT d.source
       FROM chunks c JOIN documents d ON d.id = c.document_id,
         (SELECT replace(plainto_tsquery('english', $1)::text, '&', '|')::tsquery AS query) q
       WHERE c.search_vector @@ q.query
       ORDER BY ts_rank_cd(c.search_vector, q.query) DESC, c.id
       LIMIT $2`,
      [text, topK],
    );
    return rows.map((r) => r.source);
  };

/** The same Reciprocal Rank Fusion that the store does in SQL. */
const fuse =
  (...searches: Search[]): Search =>
  async (text, embedding) => {
    const scores = new Map<string, number>();
    for (const search of searches) {
      for (const [i, source] of (await search(text, embedding)).entries()) {
        scores.set(source, (scores.get(source) ?? 0) + 1 / (60 + i + 1));
      }
    }
    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, K)
      .map(([source]) => source);
  };

const variants: Record<string, Search> = {
  'text (ts_rank_cd)': tsRankCd(),
  'text (BM25)': searchStore('text'),
  vector: searchStore('vector'),
  'vector + ts_rank_cd': fuse(searchStore('vector', 50), tsRankCd(50)),
  'hybrid (vector + BM25)': searchStore('hybrid'),
};

const results: Record<string, Record<string, number>> = {};
const latency: Record<string, string> = {};
for (const [name, search] of Object.entries(variants)) {
  const scores = [];
  for (const [i, q] of queries.entries()) {
    const expected = relevantByQuery.get(q._id)!;
    const startedAt = performance.now();
    const found = await search(q.text, queryVectors[i]);
    const ms = performance.now() - startedAt;
    const relevant = found.map((source) => expected.has(source));
    scores.push({
      ms,
      ndcg: ndcgAt(relevant, K, expected.size),
      recall: recallAt(relevant, K, expected.size),
      rr: reciprocalRankAt(relevant, K),
    });
  }
  results[name] = {
    [`nDCG@${K}`]: round(mean(scores.map((s) => s.ndcg))),
    [`recall@${K}`]: round(mean(scores.map((s) => s.recall))),
    [`MRR@${K}`]: round(mean(scores.map((s) => s.rr))),
  };
  latency[name] = `${round(median(scores.map((s) => s.ms)), 1)} ms`;
}
await db.close();

console.table(results);
// Printed but not saved: it depends on the machine.
console.log('Median search latency:', latency);
saveReport('scifact-search', {
  dataset: DATASET,
  embeddingModel: embeddings.model,
  documents: corpus.length,
  queries: queries.length,
  results,
});

/** Embedding the corpus takes minutes on a CPU, so keep the vectors between runs. */
async function embedCorpus(texts: string[]): Promise<number[][]> {
  const { model, dimensions } = embeddings;
  const file = `${CACHE}/${model.replace(/\W+/g, '-')}-${dimensions}.f32`;
  if (!existsSync(file)) {
    const startedAt = performance.now();
    const flat: number[] = [];
    for (let i = 0; i < texts.length; i += 64) {
      const { vectors } = await embeddings.embedDocuments(texts.slice(i, i + 64));
      for (const vector of vectors) flat.push(...vector);
      process.stderr.write(`\rembedding ${Math.min(i + 64, texts.length)}/${texts.length}`);
    }
    process.stderr.write(` in ${Math.round((performance.now() - startedAt) / 1000)} s\n`);
    writeFileSync(file, new Uint8Array(Float32Array.from(flat).buffer));
  }
  const bytes = readFileSync(file);
  const flat = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  return texts.map((_, i) => Array.from(flat.subarray(i * dimensions, (i + 1) * dimensions)));
}
