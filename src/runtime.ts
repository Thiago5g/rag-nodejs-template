import path from 'node:path';
import { loadConfig, loadEnvFile, type Config } from './config.js';
import { PostgresDatabase, type Database } from './db/connection.js';
import { runMigrations } from './db/migrations.js';
import { LocalEmbeddings } from './embeddings/local.js';
import { OpenAIEmbeddings, type EmbeddingProvider } from './embeddings/provider.js';
import { ExtractiveGenerator } from './generation/extractive.js';
import type { AnswerGenerator } from './generation/generator.js';
import { OpenAIGenerator } from './generation/openai.js';
import { IngestionPipeline } from './ingestion/pipeline.js';
import { createLogger, type Logger } from './observability/logger.js';
import { RagService } from './rag-service.js';
import { Retriever } from './retrieval/retriever.js';
import { DocumentStore } from './store/document-store.js';

export interface Runtime {
  config: Config;
  logger: Logger;
  store: DocumentStore;
  pipeline: IngestionPipeline;
  rag: RagService;
  close(): Promise<void>;
}

export function createEmbeddings(config: Config): EmbeddingProvider {
  const { embeddingModel: model, embeddingDimensions: dimensions } = config;
  return config.embeddingProvider === 'openai'
    ? new OpenAIEmbeddings({ apiKey: config.openaiApiKey!, model, dimensions })
    : new LocalEmbeddings({ model, dimensions, cacheDir: config.modelCacheDir });
}

export function createGenerator(config: Config): AnswerGenerator {
  if (config.llmProvider === 'extractive') return new ExtractiveGenerator();
  return new OpenAIGenerator({
    // OPENAI_API_KEY is never sent to a custom base URL, which may belong to someone else.
    apiKey: config.llmApiKey ?? (config.llmBaseUrl ? 'not-needed' : config.openaiApiKey!),
    baseUrl: config.llmBaseUrl,
    model: config.llmModel,
    maxOutputTokens: config.llmMaxOutputTokens,
    temperature: config.llmTemperature,
  });
}

/** Wire the application around a database and bring its schema up to date. */
export async function buildRuntime(
  config: Config,
  db: Database,
  overrides: { embeddings?: EmbeddingProvider; generator?: AnswerGenerator } = {},
): Promise<Runtime> {
  const logger = createLogger(config.logLevel);
  const embeddings = overrides.embeddings ?? createEmbeddings(config);
  const store = new DocumentStore(db, embeddings.model, embeddings.dimensions);

  const applied = await runMigrations(db);
  if (applied.length > 0) logger.info({ event: 'migrated', applied }, 'migrations applied');
  await store.ensureVectorIndex();

  const { llmInputPricePer1M: input, llmOutputPricePer1M: output } = config;
  return {
    config,
    logger,
    store,
    pipeline: new IngestionPipeline(embeddings, store, {
      chunkSize: config.chunkSize,
      chunkOverlap: config.chunkOverlap,
    }),
    rag: new RagService({
      retriever: new Retriever(embeddings, store, {
        topK: config.retrievalTopK,
        mode: config.retrievalMode,
      }),
      generator: overrides.generator ?? createGenerator(config),
      embeddingModel: embeddings.model,
      logger,
      llmPrice: input !== undefined && output !== undefined ? { input, output } : undefined,
    }),
    close: () => db.close(),
  };
}

/** Entry point shared by the server, the CLI and the MCP server. */
export async function startRuntime(overrides: Partial<Config> = {}): Promise<Runtime> {
  loadEnvFile();
  const config = { ...loadConfig(), ...overrides };
  const db = new PostgresDatabase(config.databaseUrl);
  try {
    return await buildRuntime(config, db);
  } catch (err) {
    await db.close();
    throw err;
  }
}

/** Resolve a path given by a client, or return null when it leaves `root`. */
export function resolveInside(root: string, requested: string): string | null {
  const base = path.resolve(root);
  const target = path.resolve(base, requested);
  const relative = path.relative(base, target);
  return relative.startsWith('..') || path.isAbsolute(relative) ? null : target;
}
