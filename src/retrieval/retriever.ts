import type { EmbeddingProvider } from '../embeddings/provider.js';
import type {
  DocumentStore,
  MetadataFilter,
  SearchMode,
  SearchResult,
} from '../store/document-store.js';

export interface RetrieveOptions {
  topK?: number;
  mode?: SearchMode;
  filter?: MetadataFilter;
}

export interface RetrievalResult {
  mode: SearchMode;
  results: SearchResult[];
  usage: { embeddingTokens: number; embeddingMs: number; searchMs: number };
}

export class Retriever {
  constructor(
    private embeddings: EmbeddingProvider,
    private store: DocumentStore,
    private defaults: { topK: number; mode: SearchMode },
  ) {}

  async retrieve(query: string, options: RetrieveOptions = {}): Promise<RetrievalResult> {
    const mode = options.mode ?? this.defaults.mode;

    const startedAt = performance.now();
    const embedded = mode === 'text' ? undefined : await this.embeddings.embedQuery(query);
    const embeddedAt = performance.now();

    const results = await this.store.search({
      mode,
      text: query,
      embedding: embedded?.vector,
      topK: options.topK ?? this.defaults.topK,
      filter: options.filter,
    });

    return {
      mode,
      results,
      usage: {
        embeddingTokens: embedded?.tokens ?? 0,
        embeddingMs: Math.round(embeddedAt - startedAt),
        searchMs: Math.round(performance.now() - embeddedAt),
      },
    };
  }
}
