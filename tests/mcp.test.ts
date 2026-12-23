import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { listFiles } from '../src/ingestion/loaders.js';
import { createMcpServer } from '../src/mcp/server.js';
import type { Runtime } from '../src/runtime.js';
import { createTestRuntime } from './helpers/runtime.js';

let runtime: Runtime;
let client: Client;

beforeAll(async () => {
  runtime = await createTestRuntime({ env: { RETRIEVAL_MODE: 'text' } });
  await runtime.pipeline.ingestFiles(listFiles('sample-docs'));

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(runtime).connect(serverSide);
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
});
afterAll(async () => {
  await client.close();
  await runtime.close();
});

it('lists its tools as read-only', async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    'ask_documents',
    'list_documents',
    'search_documents',
  ]);
  expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
});

it('search_documents returns passages, as data and as text', async () => {
  const result = await client.callTool({
    name: 'search_documents',
    arguments: { query: 'rate limit', topK: 2, type: 'markdown' },
  });
  const { passages } = result.structuredContent as { passages: { content: string }[] };
  expect(passages).toHaveLength(2);
  expect(result.content[0]).toMatchObject({ type: 'text' });
});

it('ask_documents returns an answer with citations', async () => {
  const result = await client.callTool({
    name: 'ask_documents',
    arguments: { question: 'When do tokens expire?' },
  });
  const { answered, answer, citations } = result.structuredContent as {
    answered: boolean;
    answer: string;
    citations: { number: number; content: string }[];
  };
  expect(answered).toBe(true);
  expect(answer).toMatch(/\[1\]/);
  expect(citations[0].content).toContain('expire');
});

it('list_documents shows what is available', async () => {
  const result = await client.callTool({ name: 'list_documents', arguments: {} });
  const { documents } = result.structuredContent as { documents: { source: string }[] };
  expect(documents.map((d) => d.source)).toContain('sample-docs/architecture.md');
});

it('reports invalid arguments as a tool error the model can read', async () => {
  const result = await client.callTool({
    name: 'search_documents',
    arguments: { query: 'x', topK: 999 },
  });
  expect(result.isError).toBe(true);
});
