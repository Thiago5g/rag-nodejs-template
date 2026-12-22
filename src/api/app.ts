import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import { z } from 'zod';
import { listFiles } from '../ingestion/loaders.js';
import { resolveInside, type Runtime } from '../runtime.js';

const retrievalOptions = {
  topK: z.number().int().min(1).max(50).optional(),
  mode: z.enum(['hybrid', 'vector', 'text']).optional(),
  filter: z.record(z.string(), z.unknown()).optional(),
};
const searchBody = z.object({ query: z.string().trim().min(1).max(2000), ...retrievalOptions });
const queryBody = z.object({ question: z.string().trim().min(1).max(2000), ...retrievalOptions });
const ingestBody = z.object({ directory: z.string().default('.') });

export function createApp({ config, logger, pipeline, rag, store }: Runtime): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestLog(logger));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (_req, res) => {
    try {
      res.json({ status: 'ok', ...(await store.getStats()) });
    } catch (err) {
      logger.error({ event: 'health', err }, 'database unavailable');
      res.status(503).json({ status: 'error', message: 'Database unavailable' });
    }
  });

  app.post('/search', async (req, res) => {
    const { query, ...options } = searchBody.parse(req.body);
    res.json(await rag.search(query, options));
  });

  app.post('/query', async (req, res) => {
    const { question, ...options } = queryBody.parse(req.body);
    // `retrieved` repeats whole passages; POST /search returns them when needed.
    const { retrieved: _retrieved, ...answer } = await rag.ask(question, options);
    res.json(answer);
  });

  app.post('/ingest', async (req, res) => {
    const { directory } = ingestBody.parse(req.body ?? {});
    const target = resolveInside(config.docsRoot, directory);
    if (!target) {
      res.status(403).json({ error: 'Directory is outside DOCS_ROOT' });
      return;
    }
    if (!existsSync(target)) {
      res.status(404).json({ error: 'Directory not found' });
      return;
    }
    // Resolve links too: a symlink inside the root may point anywhere.
    if (!resolveInside(realpathSync(config.docsRoot), realpathSync(target))) {
      res.status(403).json({ error: 'Directory is outside DOCS_ROOT' });
      return;
    }

    const documents = await pipeline.ingestFiles(listFiles(target));
    logger.info({ event: 'ingest', documents: documents.length }, 'ingestion completed');
    res.json({ documents });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use(errorHandler(logger));
  return app;
}

function requestLog(logger: Runtime['logger']): RequestHandler {
  return (req, res, next) => {
    const requestId = randomUUID();
    const startedAt = performance.now();
    res.setHeader('x-request-id', requestId);
    res.on('finish', () => {
      logger.info(
        {
          event: 'http',
          requestId,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          ms: Math.round(performance.now() - startedAt),
        },
        'request completed',
      );
    });
    next();
  };
}

function errorHandler(logger: Runtime['logger']): ErrorRequestHandler {
  return (err, _req, res, _next) => {
    if (err instanceof z.ZodError) {
      const issues = err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
      res.status(400).json({ error: 'Invalid request', issues });
      return;
    }
    // Errors raised by express.json(): malformed or oversized bodies.
    const status = (err as { status?: number }).status;
    if (status && status >= 400 && status < 500) {
      res.status(status).json({ error: 'Invalid request body' });
      return;
    }
    logger.error(
      { event: 'error', err, requestId: res.getHeader('x-request-id') },
      'request failed',
    );
    res.status(500).json({ error: 'Internal server error' });
  };
}
