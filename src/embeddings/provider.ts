import OpenAI from 'openai';

export interface EmbeddingBatch {
  vectors: number[][];
  /** Tokens billed by the provider; 0 when the model runs locally. */
  tokens: number;
}

export interface EmbeddingProvider {
  /** Stored with every chunk: vectors are only comparable within one model. */
  readonly model: string;
  readonly dimensions: number;
  embedDocuments(texts: string[]): Promise<EmbeddingBatch>;
  /** Separate from documents because retrieval models may treat queries differently. */
  embedQuery(text: string): Promise<{ vector: number[]; tokens: number }>;
}

export class OpenAIEmbeddings implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  private client: OpenAI;

  constructor(config: { apiKey: string; model: string; dimensions: number; client?: OpenAI }) {
    this.client = config.client ?? new OpenAI({ apiKey: config.apiKey });
    this.model = config.model;
    this.dimensions = config.dimensions;
  }

  async embedDocuments(texts: string[]): Promise<EmbeddingBatch> {
    if (texts.length === 0) return { vectors: [], tokens: 0 };
    const response = await this.client.embeddings.create({
      model: this.model,
      input: texts,
      dimensions: this.dimensions,
    });
    return {
      vectors: response.data.sort((a, b) => a.index - b.index).map((item) => item.embedding),
      tokens: response.usage.total_tokens,
    };
  }

  async embedQuery(text: string) {
    const { vectors, tokens } = await this.embedDocuments([text]);
    return { vector: vectors[0], tokens };
  }
}

/** Deterministic hash-based vectors: exercises the pipeline in tests, carries no meaning. */
export class FakeEmbeddings implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;

  constructor(dimensions = 384, model = `fake-${dimensions}`) {
    this.dimensions = dimensions;
    this.model = model;
  }

  async embedDocuments(texts: string[]): Promise<EmbeddingBatch> {
    return { vectors: texts.map((text) => this.toVector(text)), tokens: 0 };
  }

  async embedQuery(text: string) {
    return { vector: this.toVector(text), tokens: 0 };
  }

  private toVector(text: string): number[] {
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    }
    const vector = Array.from({ length: this.dimensions }, (_, i) => Math.sin(hash + i * 7919));
    const magnitude = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
    return vector.map((v) => v / magnitude);
  }
}
