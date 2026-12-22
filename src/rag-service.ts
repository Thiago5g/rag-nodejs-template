import { checkCitations } from './generation/citations.js';
import { NO_ANSWER, type AnswerGenerator } from './generation/generator.js';
import { estimateCost, type TokenPrice } from './observability/cost.js';
import type { Logger } from './observability/logger.js';
import type { RetrievalResult, RetrieveOptions, Retriever } from './retrieval/retriever.js';
import type { SearchResult } from './store/document-store.js';

export interface Citation {
  number: number;
  source: string;
  title: string | null;
  chunkId: number;
  content: string;
}

export interface Answer {
  answer: string;
  /** False when the documents do not contain the answer. */
  answered: boolean;
  /** Only the passages the answer cites, each checked against what was retrieved. */
  citations: Citation[];
  /** Citation numbers the model made up; they are removed from `answer`. */
  invalidCitations: number[];
  retrieved: SearchResult[];
  usage: AnswerUsage;
}

export interface AnswerUsage {
  model: string | null;
  embeddingTokens: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
  latencyMs: { embedding: number; search: number; generation: number; total: number };
}

/** The use cases of the project. The REST API, the CLI and the MCP server all call this class. */
export class RagService {
  constructor(
    private deps: {
      retriever: Retriever;
      generator: AnswerGenerator;
      embeddingModel: string;
      logger: Logger;
      llmPrice?: TokenPrice;
    },
  ) {}

  async search(query: string, options?: RetrieveOptions): Promise<RetrievalResult> {
    const result = await this.deps.retriever.retrieve(query, options);
    this.deps.logger.info(
      { event: 'search', mode: result.mode, results: result.results.length, ...result.usage },
      'search completed',
    );
    return result;
  }

  async ask(question: string, options?: RetrieveOptions): Promise<Answer> {
    const { embeddingModel, generator, llmPrice, logger, retriever } = this.deps;
    const startedAt = performance.now();
    const { mode, results, usage: retrieval } = await retriever.retrieve(question, options);

    const generationStartedAt = performance.now();
    // Nothing retrieved: answer without paying for a model call.
    const generated =
      results.length === 0
        ? null
        : await generator.generate(
            question,
            results.map((r, i) => ({ number: i + 1, source: r.source, content: r.content })),
          );
    const finishedAt = performance.now();

    const check = checkCitations(generated?.text ?? NO_ANSWER, results.length);
    const answered = !check.empty && !check.text.includes(NO_ANSWER);
    const checked = answered ? check : { ...check, text: NO_ANSWER, cited: [] };

    const embeddingCost = estimateCost({
      model: embeddingModel,
      inputTokens: retrieval.embeddingTokens,
    });
    const generationCost = generated ? estimateCost(generated, llmPrice) : 0;

    const usage: AnswerUsage = {
      model: generated?.model ?? null,
      embeddingTokens: retrieval.embeddingTokens,
      inputTokens: generated?.inputTokens ?? 0,
      outputTokens: generated?.outputTokens ?? 0,
      estimatedCostUsd:
        embeddingCost === null || generationCost === null ? null : embeddingCost + generationCost,
      latencyMs: {
        embedding: retrieval.embeddingMs,
        search: retrieval.searchMs,
        generation: Math.round(finishedAt - generationStartedAt),
        total: Math.round(finishedAt - startedAt),
      },
    };

    // Metrics only: questions and documents may hold private data.
    logger.info(
      {
        event: 'ask',
        mode,
        retrieved: results.length,
        answered,
        cited: checked.cited.length,
        invalidCitations: checked.invalid.length,
        ...usage,
      },
      'question answered',
    );

    return {
      answer: checked.text,
      answered,
      citations: checked.cited.map((number) => {
        const { source, title, chunkId, content } = results[number - 1];
        return { number, source, title, chunkId, content };
      }),
      invalidCitations: checked.invalid,
      retrieved: results,
      usage,
    };
  }
}
