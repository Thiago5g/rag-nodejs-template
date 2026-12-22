/**
 * Evaluates search, and optionally answers, on questions about sample-docs/.
 *
 *   npm run eval                              search only, no Docker and no API key
 *   npm run eval -- --answers                 also the answers of the configured LLM_PROVIDER
 *   npm run eval -- --min-hit-rate 0.9        exit with an error below this hit rate (CI)
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig, loadEnvFile } from '../src/config.js';
import { listFiles } from '../src/ingestion/loaders.js';
import type { AnswerUsage } from '../src/rag-service.js';
import { buildRuntime, type Runtime } from '../src/runtime.js';
import type { SearchMode, SearchResult } from '../src/store/document-store.js';
import { createTestDatabase } from '../tests/helpers/database.js';
import { hitAt, mean, median, reciprocalRankAt, round } from './metrics.js';
import { saveReport } from './report.js';

interface Question {
  id: string;
  kind: 'paraphrase' | 'exact-term' | 'unanswerable';
  question: string;
  source?: string;
  evidence?: string;
  expected?: string[][];
}

interface AnswerRow {
  id: string;
  kind: Question['kind'];
  answered: boolean;
  correct: boolean;
  cited: boolean;
  citesEvidence: boolean;
  invalidCitations: number;
  usage: AnswerUsage;
  answer: string;
}

const { values: args } = parseArgs({
  options: { answers: { type: 'boolean' }, 'min-hit-rate': { type: 'string' } },
});

const { questions } = JSON.parse(readFileSync('evals/datasets/golden.json', 'utf-8')) as {
  questions: Question[];
};
const answerable = questions.filter((q) => q.kind !== 'unanswerable');

loadEnvFile();
const config = {
  ...loadConfig({ ...process.env, DATABASE_URL: 'postgresql://unused' }),
  logLevel: 'silent' as const,
};
const runtime = await buildRuntime(config, await createTestDatabase());
const ingested = await runtime.pipeline.ingestFiles(listFiles('sample-docs'));
const failed = ingested.filter((r) => r.status !== 'created');
if (failed.length > 0) throw new Error(`Ingestion failed: ${JSON.stringify(failed)}`);
const { documents, chunks } = await runtime.store.getStats();
const topK = config.retrievalTopK;

const isRelevant = (q: Question) => (r: SearchResult) =>
  r.source === q.source && r.content.includes(q.evidence!);

console.log(
  `${answerable.length} questions, ${documents} documents, ${chunks} chunks, ${config.embeddingModel}\n`,
);

const search: Record<string, Record<string, number>> = {};
for (const mode of ['text', 'vector', 'hybrid'] satisfies SearchMode[]) {
  const scored: { kind: Question['kind']; id: string; hit: number; rr: number }[] = [];
  for (const q of answerable) {
    const { results } = await runtime.rag.search(q.question, { mode, topK: 10 });
    const relevant = results.map(isRelevant(q));
    scored.push({
      kind: q.kind,
      id: q.id,
      hit: hitAt(relevant, topK),
      rr: reciprocalRankAt(relevant, 10),
    });
  }
  const of = (kind: Question['kind']) => scored.filter((s) => s.kind === kind);
  search[mode] = {
    [`hit@${topK}`]: round(mean(scored.map((s) => s.hit))),
    'MRR@10': round(mean(scored.map((s) => s.rr))),
    'MRR@10 paraphrase': round(mean(of('paraphrase').map((s) => s.rr))),
    'MRR@10 exact-term': round(mean(of('exact-term').map((s) => s.rr))),
  };
  const missed = scored.filter((s) => !s.hit).map((s) => s.id);
  if (missed.length > 0) console.log(`${mode}: not in the top ${topK}: ${missed.join(', ')}`);
}
console.table(search);

saveReport('golden-search', {
  embeddingModel: config.embeddingModel,
  questions: answerable.length,
  documents,
  chunks,
  search,
});
if (args.answers) await evaluateAnswers(runtime);
await runtime.close();

const minimum = Number(args['min-hit-rate'] ?? 0);
const hitRate = search.hybrid[`hit@${topK}`];
if (hitRate < minimum) {
  console.error(`Hybrid hit@${topK} is ${hitRate}, below the minimum of ${minimum}.`);
  process.exitCode = 1;
}

async function evaluateAnswers({ rag }: Runtime): Promise<void> {
  const rows: AnswerRow[] = [];
  for (const q of questions) {
    const { answer, answered, citations, invalidCitations, usage } = await rag.ask(q.question);
    const text = answer.toLowerCase();
    rows.push({
      id: q.id,
      kind: q.kind,
      answered,
      correct:
        q.kind === 'unanswerable'
          ? !answered
          : answered &&
            q.expected!.every((options) => options.some((o) => text.includes(o.toLowerCase()))),
      cited: citations.length > 0,
      citesEvidence: citations.some(
        (c) => c.source === q.source && c.content.includes(q.evidence ?? '\0'),
      ),
      invalidCitations: invalidCitations.length,
      usage,
      answer,
    });
  }

  const real = rows.filter((r) => r.kind !== 'unanswerable');
  const trick = rows.filter((r) => r.kind === 'unanswerable');
  const rate = (list: AnswerRow[], test: (r: AnswerRow) => boolean) =>
    round(mean(list.map((r) => (test(r) ? 1 : 0))));
  const costs = rows.map((r) => r.usage.estimatedCostUsd);

  const answers = {
    'contains the expected fact': rate(real, (r) => r.correct),
    'cites the passage with the evidence': rate(real, (r) => r.citesEvidence),
    'has at least one citation': rate(real, (r) => r.cited),
    'refuses unanswerable questions': rate(trick, (r) => r.correct),
    'invented citations (total)': rows.reduce((n, r) => n + r.invalidCitations, 0),
    'input tokens (mean)': round(mean(rows.map((r) => r.usage.inputTokens)), 0),
    'output tokens (mean)': round(mean(rows.map((r) => r.usage.outputTokens)), 0),
    'generation ms (median)': median(rows.map((r) => r.usage.latencyMs.generation)),
    'estimated cost, all questions (USD)': costs.includes(null)
      ? null
      : round(
          costs.reduce<number>((sum, c) => sum + c!, 0),
          6,
        ),
  };
  const model = rows.find((r) => r.usage.model)?.usage.model ?? 'none';
  console.log(`\nAnswers by ${model}`);
  console.table(answers);

  const slug = model.replace(/[^\w.-]+/g, '-');
  saveReport(`golden-answers-${slug}`, {
    model,
    embeddingModel: config.embeddingModel,
    questions: rows.length,
    answers,
    details: rows.map(({ usage: _usage, ...row }) => row),
  });
}
