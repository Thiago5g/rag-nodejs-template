import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/api/app.js';
import type { Runtime } from '../src/runtime.js';
import { createTestRuntime } from './helpers/runtime.js';

let runtime: Runtime;
let app: ReturnType<typeof createApp>;
const generate = vi.fn();

beforeAll(async () => {
  runtime = await createTestRuntime({ generator: { generate } });
  app = createApp(runtime);
});
afterAll(() => runtime.close());

it('answers without calling the model while the knowledge base is empty', async () => {
  const res = await request(app).post('/query').send({ question: 'Anything?' }).expect(200);
  expect(res.body).toMatchObject({ answered: false, citations: [], usage: { model: null } });
  expect(generate).not.toHaveBeenCalled();
});

describe('with the sample documents', () => {
  beforeAll(async () => {
    const res = await request(app).post('/ingest').send({}).expect(200);
    expect(res.body.documents.length).toBeGreaterThan(0);
  });

  it('GET /health counts what is stored', async () => {
    const res = await request(app).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.chunks).toBeGreaterThan(0);
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('POST /search returns ranked passages', async () => {
    const res = await request(app)
      .post('/search')
      .send({ query: 'rate limit', topK: 2, mode: 'text', filter: { type: 'markdown' } })
      .expect(200);
    expect(res.body.results).toHaveLength(2);
    expect(res.body.results[0].content.toLowerCase()).toContain('rate limit');
  });

  it('POST /query returns only citations that exist, with usage and cost', async () => {
    generate.mockResolvedValueOnce({
      text: 'It is limited [2][99].',
      model: 'gpt-6-luna',
      inputTokens: 1000,
      cachedInputTokens: 0,
      outputTokens: 100,
    });
    const res = await request(app)
      .post('/query')
      .send({ question: 'What is the rate limit?' })
      .expect(200);

    expect(res.body.answer).toBe('It is limited [2].');
    expect(res.body.citations).toMatchObject([{ number: 2 }]);
    expect(res.body.invalidCitations).toEqual([99]);
    expect(res.body.usage).toMatchObject({ inputTokens: 1000, outputTokens: 100 });
    expect(res.body.usage.estimatedCostUsd).toBeCloseTo(0.00015, 10);
  });

  it.each(['[1]', "I don't have enough information to answer that question. [1]"])(
    'reports %j as not answered, without citations',
    async (text) => {
      generate.mockResolvedValueOnce({
        text,
        model: 'local',
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
      });
      const res = await request(app).post('/query').send({ question: 'rate limit' }).expect(200);
      expect(res.body).toMatchObject({ answered: false, citations: [] });
      expect(res.body.answer).toBe("I don't have enough information to answer that question.");
    },
  );

  it('hides internal errors from the client', async () => {
    generate.mockRejectedValueOnce(new Error('secret detail'));
    const res = await request(app).post('/query').send({ question: 'rate limit' }).expect(500);
    expect(res.text).not.toContain('secret detail');
  });
});

describe('validation', () => {
  it.each([
    ['/query', {}],
    ['/query', { question: '   ' }],
    ['/search', { query: 'x', mode: 'magic' }],
    ['/search', { query: 'x', topK: 1000 }],
  ])('POST %s rejects %j', async (path, body) => {
    const res = await request(app).post(path).send(body).expect(400);
    expect(res.body.issues).toHaveLength(1);
  });

  it('rejects malformed JSON', async () => {
    await request(app)
      .post('/query')
      .set('content-type', 'application/json')
      .send('{oops')
      .expect(400);
  });

  it.each(['..', '../src', 'C:\\Windows', '/etc'])(
    'does not ingest %s, outside DOCS_ROOT',
    async (directory) => {
      const res = await request(app).post('/ingest').send({ directory });
      expect([403, 404]).toContain(res.status);
    },
  );
});
