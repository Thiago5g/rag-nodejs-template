import type { FeatureExtractionPipeline } from '@huggingface/transformers';
import type { EmbeddingBatch, EmbeddingProvider } from './provider.js';

const BATCH_SIZE = 16;

/** BGE models expect this prefix on queries only: https://huggingface.co/BAAI/bge-small-en-v1.5 */
const BGE_QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

/**
 * Embeddings computed in this process with Transformers.js (ONNX, CPU).
 * No API key; the model is downloaded on first use and cached on disk.
 */
export class LocalEmbeddings implements EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  private isBge: boolean;
  private cacheDir: string;
  private extractor?: Promise<FeatureExtractionPipeline>;

  constructor(config: { model: string; dimensions: number; cacheDir: string }) {
    this.model = config.model;
    this.dimensions = config.dimensions;
    this.cacheDir = config.cacheDir;
    this.isBge = /bge-.*-en/i.test(config.model);
  }

  async embedDocuments(texts: string[]): Promise<EmbeddingBatch> {
    const extractor = await this.load();
    // Texts in a batch are padded to the longest one, so batch texts of similar length.
    const order = texts.map((_, i) => i).sort((a, b) => texts[a].length - texts[b].length);
    const vectors = new Array<number[]>(texts.length);
    for (let i = 0; i < order.length; i += BATCH_SIZE) {
      const batch = order.slice(i, i + BATCH_SIZE);
      const output = await extractor(
        batch.map((index) => texts[index]),
        { pooling: this.isBge ? 'cls' : 'mean', normalize: true },
      );
      const rows = output.tolist() as number[][];
      batch.forEach((index, row) => (vectors[index] = rows[row]));
    }
    return { vectors, tokens: 0 };
  }

  async embedQuery(text: string) {
    const { vectors } = await this.embedDocuments([this.isBge ? BGE_QUERY_PREFIX + text : text]);
    return { vector: vectors[0], tokens: 0 };
  }

  private load(): Promise<FeatureExtractionPipeline> {
    this.extractor ??= (async () => {
      // Imported lazily: the ONNX runtime is large and the OpenAI provider does not need it.
      const { env, pipeline } = await import('@huggingface/transformers');
      env.cacheDir = this.cacheDir;
      return pipeline('feature-extraction', this.model, { dtype: 'q8' });
    })();
    // A failed download must not be remembered forever.
    this.extractor.catch(() => (this.extractor = undefined));
    return this.extractor;
  }
}
