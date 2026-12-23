import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { RagService } from '../rag-service.js';
import type { DocumentStore } from '../store/document-store.js';

const searchInput = z.object({
  query: z.string().min(1).describe('What to look for, in natural language or exact terms'),
  topK: z.number().int().min(1).max(20).default(5).describe('How many passages to return'),
  type: z
    .enum(['markdown', 'text', 'pdf'])
    .optional()
    .describe('Only search documents of this type'),
});

const searchOutput = z.object({
  passages: z.array(
    z.object({ source: z.string(), title: z.string().nullable(), content: z.string() }),
  ),
});

const askInput = z.object({ question: z.string().min(1).describe('A complete question') });

const askOutput = z.object({
  answered: z.boolean(),
  answer: z.string(),
  citations: z.array(z.object({ number: z.number(), source: z.string(), content: z.string() })),
});

const listOutput = z.object({
  documents: z.array(
    z.object({ source: z.string(), title: z.string().nullable(), chunks: z.number() }),
  ),
});

const readOnly = { readOnlyHint: true };

/** Exposes the knowledge base as MCP tools, so that any MCP client can search it. */
export function createMcpServer(deps: { rag: RagService; store: DocumentStore }): McpServer {
  const server = new McpServer({ name: 'rag-nodejs-template', version: '2.0.0' });

  server.registerTool(
    'search_documents',
    {
      description:
        'Search the knowledge base (semantic and keyword search combined) and return the most relevant passages. Prefer this tool when you will write the answer yourself.',
      inputSchema: searchInput,
      outputSchema: searchOutput,
      annotations: readOnly,
    },
    async ({ query, topK, type }) => {
      const { results } = await deps.rag.search(query, {
        topK,
        filter: type ? { type } : undefined,
      });
      return structured({
        passages: results.map(({ source, title, content }) => ({ source, title, content })),
      });
    },
  );

  server.registerTool(
    'ask_documents',
    {
      description:
        'Answer a question from the knowledge base, with the passages that the answer cites.',
      inputSchema: askInput,
      outputSchema: askOutput,
      annotations: readOnly,
    },
    async ({ question }) => {
      const { answered, answer, citations } = await deps.rag.ask(question);
      return structured({
        answered,
        answer,
        citations: citations.map(({ number, source, content }) => ({ number, source, content })),
      });
    },
  );

  server.registerTool(
    'list_documents',
    {
      description: 'List the documents available in the knowledge base.',
      inputSchema: z.object({}),
      outputSchema: listOutput,
      annotations: readOnly,
    },
    async () => {
      const documents = await deps.store.listDocuments();
      return structured({
        documents: documents.map(({ source, title, chunks }) => ({ source, title, chunks })),
      });
    },
  );

  return server;
}

/** The same data twice: typed for clients that read it, as text for those that do not. */
function structured<T extends Record<string, unknown>>(value: T) {
  return {
    structuredContent: value,
    content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
  };
}
