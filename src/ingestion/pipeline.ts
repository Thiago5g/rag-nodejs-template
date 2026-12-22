import { createHash } from 'node:crypto';
import type { EmbeddingProvider } from '../embeddings/provider.js';
import type { DocumentStore } from '../store/document-store.js';
import { chunkMarkdown, chunkText, type Chunk, type ChunkOptions } from './chunker.js';
import { loadFile, type LoadedDocument } from './loaders.js';

export interface IngestResult {
  source: string;
  status: 'created' | 'updated' | 'unchanged' | 'empty' | 'failed';
  chunks: number;
  tokens: number;
  error?: string;
}

const EMBEDDING_BATCH_SIZE = 100;

/** Part of the content hash. Increase it when chunks or embedded text are built differently. */
const PIPELINE_VERSION = 2;

/** Load → chunk → embed → store. Running it again only processes what changed. */
export class IngestionPipeline {
  constructor(
    private embeddings: EmbeddingProvider,
    private store: DocumentStore,
    private chunkOptions: ChunkOptions,
  ) {}

  async ingestDocument(doc: LoadedDocument): Promise<IngestResult> {
    const { source } = doc;
    const contentHash = this.hash(doc);
    const storedHash = await this.store.getContentHash(source);
    if (storedHash === contentHash) return { source, status: 'unchanged', chunks: 0, tokens: 0 };

    const split = doc.metadata.type === 'markdown' ? chunkMarkdown : chunkText;
    const chunks = split(doc.content, this.chunkOptions);
    if (chunks.length === 0) return { source, status: 'empty', chunks: 0, tokens: 0 };

    const vectors: number[][] = [];
    let tokens = 0;
    for (let i = 0; i < chunks.length; i += EMBEDDING_BATCH_SIZE) {
      const batch = chunks.slice(i, i + EMBEDDING_BATCH_SIZE).map((c) => withContext(doc, c));
      const result = await this.embeddings.embedDocuments(batch);
      vectors.push(...result.vectors);
      tokens += result.tokens;
    }

    await this.store.saveDocument({
      source,
      title: doc.title,
      metadata: doc.metadata,
      contentHash,
      chunks: chunks.map((chunk, i) => ({
        content: chunk.content,
        chunkIndex: chunk.index,
        // Document metadata is copied to the chunks so that searches can filter on it.
        metadata: {
          ...doc.metadata,
          ...chunk.metadata,
          source,
          title: doc.title,
          ...(chunk.headings && { headings: chunk.headings }),
        },
        embedding: vectors[i],
      })),
    });

    return {
      source,
      status: storedHash === null ? 'created' : 'updated',
      chunks: chunks.length,
      tokens,
    };
  }

  /** Ingest files one at a time, to bound memory. One bad file does not stop the rest. */
  async ingestFiles(
    files: string[],
    onProgress?: (result: IngestResult, index: number, total: number) => void,
  ): Promise<IngestResult[]> {
    const results: IngestResult[] = [];
    for (const [i, file] of files.entries()) {
      let result: IngestResult;
      try {
        result = await this.ingestDocument(await loadFile(file));
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        result = { source: file, status: 'failed', chunks: 0, tokens: 0, error };
      }
      results.push(result);
      onProgress?.(result, i + 1, files.length);
    }
    return results;
  }

  /** Everything that changes the stored chunks: the document and how it is split. */
  private hash(doc: LoadedDocument): string {
    return createHash('sha256')
      .update(
        JSON.stringify([PIPELINE_VERSION, doc.content, doc.title, doc.metadata, this.chunkOptions]),
      )
      .digest('hex');
  }
}

/**
 * A chunk such as "It expires after 24 hours" is meaningless alone, so it is
 * embedded below the title and headings it came from. Only the embedding sees
 * this prefix; the stored content stays identical to the document.
 */
function withContext(doc: LoadedDocument, chunk: Chunk): string {
  const context = [...new Set([doc.title, ...(chunk.headings ?? [])])].join(' > ');
  return `${context}\n\n${chunk.content}`;
}
