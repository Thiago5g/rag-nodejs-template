import { existsSync } from 'node:fs';
import { z } from 'zod';

const EMBEDDING_DEFAULTS = {
  local: { model: 'Xenova/bge-small-en-v1.5', dimensions: 384 },
  openai: { model: 'text-embedding-3-small', dimensions: 1536 },
} as const;

/** pgvector can only build an HNSW index on `vector` columns up to this size. */
const MAX_INDEXABLE_DIMENSIONS = 2000;

const configSchema = z
  .object({
    databaseUrl: z.url(),

    openaiApiKey: z.string().optional(),

    embeddingProvider: z.enum(['local', 'openai']).default('local'),
    embeddingModel: z.string().optional(),
    embeddingDimensions: z.coerce.number().int().min(1).max(MAX_INDEXABLE_DIMENSIONS).optional(),

    llmProvider: z.enum(['extractive', 'openai']).default('extractive'),
    llmModel: z.string().default('gpt-6-luna'),
    llmBaseUrl: z.url().optional(),
    llmApiKey: z.string().optional(),
    llmMaxOutputTokens: z.coerce.number().int().min(1).default(4096),
    llmTemperature: z.coerce.number().min(0).max(2).optional(),
    llmInputPricePer1M: z.coerce.number().min(0).optional(),
    llmOutputPricePer1M: z.coerce.number().min(0).optional(),

    chunkSize: z.coerce.number().int().min(100).default(1000),
    chunkOverlap: z.coerce.number().int().min(0).default(200),

    retrievalTopK: z.coerce.number().int().min(1).max(50).default(8),
    retrievalMode: z.enum(['hybrid', 'vector', 'text']).default('hybrid'),

    modelCacheDir: z.string().default('.cache/models'),
    docsRoot: z.string().default('./sample-docs'),
    port: z.coerce.number().int().default(3000),
    logLevel: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
  })
  .superRefine((c, ctx) => {
    if (c.chunkOverlap >= c.chunkSize) {
      ctx.addIssue({
        code: 'custom',
        path: ['chunkOverlap'],
        message: 'CHUNK_OVERLAP must be smaller than CHUNK_SIZE',
      });
    }
    if (c.embeddingProvider === 'openai' && !c.openaiApiKey) {
      ctx.addIssue({
        code: 'custom',
        path: ['openaiApiKey'],
        message: 'OPENAI_API_KEY is required when EMBEDDING_PROVIDER=openai',
      });
    }
    // A custom base URL means another vendor or a local server, which may need no key.
    if (c.llmProvider === 'openai' && !c.llmBaseUrl && !c.llmApiKey && !c.openaiApiKey) {
      ctx.addIssue({
        code: 'custom',
        path: ['openaiApiKey'],
        message: 'OPENAI_API_KEY is required when LLM_PROVIDER=openai and LLM_BASE_URL is not set',
      });
    }
  })
  .transform((c) => ({
    ...c,
    embeddingModel: c.embeddingModel ?? EMBEDDING_DEFAULTS[c.embeddingProvider].model,
    embeddingDimensions:
      c.embeddingDimensions ?? EMBEDDING_DEFAULTS[c.embeddingProvider].dimensions,
  }));

export type Config = z.infer<typeof configSchema>;

/** Load `.env` from the working directory. Variables already set in the shell win. */
export function loadEnvFile(path = '.env'): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // `FOO=` in a .env file or in Compose means "not set", not "empty string".
  const read = (name: string) => env[name]?.trim() || undefined;

  const result = configSchema.safeParse({
    databaseUrl: read('DATABASE_URL'),
    openaiApiKey: read('OPENAI_API_KEY'),
    embeddingProvider: read('EMBEDDING_PROVIDER'),
    embeddingModel: read('EMBEDDING_MODEL'),
    embeddingDimensions: read('EMBEDDING_DIMENSIONS'),
    llmProvider: read('LLM_PROVIDER'),
    llmModel: read('LLM_MODEL'),
    llmBaseUrl: read('LLM_BASE_URL'),
    llmApiKey: read('LLM_API_KEY'),
    llmMaxOutputTokens: read('LLM_MAX_OUTPUT_TOKENS'),
    llmTemperature: read('LLM_TEMPERATURE'),
    llmInputPricePer1M: read('LLM_INPUT_PRICE_PER_1M'),
    llmOutputPricePer1M: read('LLM_OUTPUT_PRICE_PER_1M'),
    chunkSize: read('CHUNK_SIZE'),
    chunkOverlap: read('CHUNK_OVERLAP'),
    retrievalTopK: read('RETRIEVAL_TOP_K'),
    retrievalMode: read('RETRIEVAL_MODE'),
    modelCacheDir: read('MODEL_CACHE_DIR'),
    docsRoot: read('DOCS_ROOT'),
    port: read('PORT'),
    logLevel: read('LOG_LEVEL'),
  });

  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
