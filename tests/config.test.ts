import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGenerator } from '../src/runtime.js';

const base = { DATABASE_URL: 'postgresql://localhost/rag' };

describe('loadConfig', () => {
  it('needs only a database URL: the defaults run without any API key', () => {
    expect(loadConfig(base)).toMatchObject({
      embeddingProvider: 'local',
      embeddingDimensions: 384,
      llmProvider: 'extractive',
      retrievalMode: 'hybrid',
    });
  });

  it('picks the model and dimensions of the chosen embedding provider', () => {
    expect(
      loadConfig({ ...base, EMBEDDING_PROVIDER: 'openai', OPENAI_API_KEY: 'test' }),
    ).toMatchObject({ embeddingModel: 'text-embedding-3-small', embeddingDimensions: 1536 });
  });

  it('treats empty variables as not set', () => {
    expect(loadConfig({ ...base, LLM_BASE_URL: '', CHUNK_SIZE: ' ' }).chunkSize).toBe(1000);
  });

  it.each([
    [{}, 'databaseUrl'],
    [{ ...base, EMBEDDING_PROVIDER: 'openai' }, 'OPENAI_API_KEY is required'],
    [{ ...base, LLM_PROVIDER: 'openai' }, 'OPENAI_API_KEY is required'],
    [{ ...base, CHUNK_SIZE: '200', CHUNK_OVERLAP: '200' }, 'CHUNK_OVERLAP must be smaller'],
    [{ ...base, EMBEDDING_DIMENSIONS: '3072' }, 'embeddingDimensions'],
  ])('rejects %j', (env, message) => {
    expect(() => loadConfig(env)).toThrow(message);
  });

  it('does not send OPENAI_API_KEY to a custom LLM server', async () => {
    let authorization: string | undefined;
    const server = createServer((req, res) => {
      authorization = req.headers.authorization;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'Hi [1].' } }] }));
    }).listen(0);
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;

    try {
      const generator = createGenerator(
        loadConfig({
          ...base,
          LLM_PROVIDER: 'openai',
          LLM_BASE_URL: `http://localhost:${port}/v1`,
          OPENAI_API_KEY: 'secret',
        }),
      );
      const passages = [{ number: 1, source: 'a.md', content: 'Hi' }];
      expect((await generator.generate('Hello?', passages)).text).toBe('Hi [1].');
      expect(authorization).toBe('Bearer not-needed');
    } finally {
      server.close();
    }
  });
});
