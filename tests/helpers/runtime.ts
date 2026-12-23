import { loadConfig } from '../../src/config.js';
import { FakeEmbeddings } from '../../src/embeddings/provider.js';
import type { AnswerGenerator } from '../../src/generation/generator.js';
import { buildRuntime, type Runtime } from '../../src/runtime.js';
import { createTestDatabase } from './database.js';

/** The real application, with a test database and fake embeddings. */
export async function createTestRuntime(
  options: { env?: NodeJS.ProcessEnv; generator?: AnswerGenerator } = {},
): Promise<Runtime> {
  const config = loadConfig({
    DATABASE_URL: 'postgresql://unused',
    LOG_LEVEL: 'silent',
    ...options.env,
  });
  return buildRuntime(config, await createTestDatabase(), {
    embeddings: new FakeEmbeddings(),
    generator: options.generator,
  });
}
