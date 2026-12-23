import { createApp } from './api/app.js';
import { startRuntime } from './runtime.js';

const runtime = await startRuntime();
const { config, logger } = runtime;

const server = createApp(runtime).listen(config.port, (err?: Error) => {
  if (err) throw err;
  logger.info(
    {
      event: 'started',
      port: config.port,
      embeddings: `${config.embeddingProvider}:${config.embeddingModel}`,
      llm: config.llmProvider === 'openai' ? config.llmModel : config.llmProvider,
    },
    `RAG API listening on http://localhost:${config.port}`,
  );
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // Finish the requests in flight, then release the database connections.
    server.close(() => void runtime.close());
  });
}
