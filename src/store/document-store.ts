import { createHash } from 'node:crypto';
import pgvector from 'pgvector/pg';
import type { Database } from '../db/connection.js';

export type SearchMode = 'hybrid' | 'vector' | 'text';
export type MetadataFilter = Record<string, unknown>;

export interface NewChunk {
  content: string;
  chunkIndex: number;
  metadata: Record<string, unknown>;
  embedding: number[];
}

export interface DocumentInput {
  source: string;
  title: string;
  metadata: Record<string, unknown>;
  contentHash: string;
  chunks: NewChunk[];
}

export interface DocumentSummary {
  source: string;
  title: string | null;
  metadata: Record<string, unknown>;
  chunks: number;
}

export interface SearchResult {
  chunkId: number;
  content: string;
  source: string;
  title: string | null;
  metadata: Record<string, unknown>;
  /** Value the results are ordered by. Its scale depends on the search mode. */
  score: number;
  /** Position in each ranking, or null when that search did not return the chunk. */
  vectorRank: number | null;
  textRank: number | null;
}

export interface SearchParams {
  mode: SearchMode;
  /** Required by the `hybrid` and `vector` modes. */
  embedding?: number[];
  /** Required by the `hybrid` and `text` modes. */
  text?: string;
  topK: number;
  filter?: MetadataFilter;
}

/** Damping constant of Reciprocal Rank Fusion, from the original paper (Cormack et al., 2009). */
const RRF_K = 60;

/** How many results each search contributes to the fusion. */
const MIN_CANDIDATES = 50;

/** Usual BM25 parameters, not tuned for any dataset. */
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const BM25_SHORTLIST = 200;

/** Escape a lexeme so that it can be cast to a one-term tsquery. */
const QUOTED_LEXEME = String.raw`'''' || replace(replace(lexeme, '\', '\\'), '''', '''''') || ''''`;

/**
 * Documents and chunks in PostgreSQL, searchable by vector (pgvector HNSW), by
 * text (BM25 over a tsvector) or both. One store works with one embedding model.
 */
export class DocumentStore {
  private vectorType: string;
  private modelLiteral: string;

  constructor(
    private db: Database,
    private model: string,
    private dimensions: number,
  ) {
    if (!Number.isInteger(dimensions) || dimensions < 1) {
      throw new Error(`Invalid embedding dimensions: ${dimensions}`);
    }
    this.vectorType = `vector(${dimensions})`;
    this.modelLiteral = `'${model.replaceAll("'", "''")}'`;
  }

  /**
   * Each model gets a partial HNSW index over its own rows, because an index
   * needs a fixed dimension. Queries must repeat the same cast and predicate.
   */
  async ensureVectorIndex(): Promise<void> {
    const suffix = createHash('sha1')
      .update(`${this.model}:${this.dimensions}`)
      .digest('hex')
      .slice(0, 12);
    await this.db.exec(`
      CREATE INDEX IF NOT EXISTS chunks_hnsw_${suffix}
        ON chunks USING hnsw ((embedding::${this.vectorType}) vector_cosine_ops)
        WITH (m = 16, ef_construction = 64)
        WHERE embedding_model = ${this.modelLiteral}`);
  }

  async getContentHash(source: string): Promise<string | null> {
    const { rows } = await this.db.query<{ content_hash: string }>(
      'SELECT content_hash FROM documents WHERE source = $1 AND embedding_model = $2',
      [source, this.model],
    );
    return rows[0]?.content_hash ?? null;
  }

  /** Insert a document, or replace it and all of its chunks, in one transaction. */
  async saveDocument(doc: DocumentInput): Promise<number> {
    for (const chunk of doc.chunks) this.assertDimensions(chunk.embedding);

    return this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: number }>(
        `INSERT INTO documents (source, title, metadata, embedding_model, content_hash)
         VALUES ($1, $2, $3::jsonb, $4, $5)
         ON CONFLICT (source, embedding_model) DO UPDATE
           SET title = EXCLUDED.title,
               metadata = EXCLUDED.metadata,
               content_hash = EXCLUDED.content_hash
         RETURNING id`,
        [doc.source, doc.title, JSON.stringify(doc.metadata), this.model, doc.contentHash],
      );
      const documentId = rows[0].id;

      await tx.query('DELETE FROM chunks WHERE document_id = $1', [documentId]);
      await tx.query(
        `INSERT INTO chunks (document_id, content, chunk_index, metadata, embedding, embedding_model)
         SELECT $1, c.content, c.chunk_index, c.metadata, c.embedding::vector, $2
         FROM jsonb_to_recordset($3::jsonb)
           AS c(content TEXT, chunk_index INT, metadata JSONB, embedding TEXT)`,
        [
          documentId,
          this.model,
          JSON.stringify(
            doc.chunks.map((c) => ({
              content: c.content,
              chunk_index: c.chunkIndex,
              metadata: c.metadata,
              embedding: pgvector.toSql(c.embedding),
            })),
          ),
        ],
      );
      return documentId;
    });
  }

  async search(params: SearchParams): Promise<SearchResult[]> {
    const { sql, values, candidates } = this.buildSearch(params);

    const rows = await this.db.transaction(async (tx) => {
      // Transaction-local settings:
      // - ef_search caps how many rows an HNSW scan returns (default 40);
      // - iterative_scan keeps scanning when the metadata filter discards rows,
      //   instead of silently returning fewer than topK results.
      await tx.query(
        `SELECT set_config('hnsw.ef_search', $1, true),
                set_config('hnsw.iterative_scan', 'strict_order', true)`,
        [String(candidates)],
      );
      const result = await tx.query<{
        chunk_id: number;
        content: string;
        source: string;
        title: string | null;
        metadata: Record<string, unknown>;
        score: number;
        vector_rank: number | null;
        text_rank: number | null;
      }>(sql, values);
      return result.rows;
    });

    return rows.map((row) => ({
      chunkId: row.chunk_id,
      content: row.content,
      source: row.source,
      title: row.title,
      metadata: row.metadata,
      score: Number(row.score),
      vectorRank: row.vector_rank,
      textRank: row.text_rank,
    }));
  }

  /** Query plan of a search, used by the tests to check that the indexes are used. */
  async explainSearch(params: SearchParams): Promise<string> {
    const { sql, values } = this.buildSearch(params);
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${sql}`, values);
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    });
  }

  async listDocuments(): Promise<DocumentSummary[]> {
    const { rows } = await this.db.query<DocumentSummary>(
      `SELECT d.source, d.title, d.metadata, COUNT(c.id)::int AS chunks
       FROM documents d LEFT JOIN chunks c ON c.document_id = d.id
       WHERE d.embedding_model = $1
       GROUP BY d.id ORDER BY d.source`,
      [this.model],
    );
    return rows;
  }

  async getStats(): Promise<{ documents: number; chunks: number }> {
    const { rows } = await this.db.query<{ documents: number; chunks: number }>(
      `SELECT (SELECT COUNT(*)::int FROM documents WHERE embedding_model = $1) AS documents,
              (SELECT COUNT(*)::int FROM chunks WHERE embedding_model = $1) AS chunks`,
      [this.model],
    );
    return rows[0];
  }

  private buildSearch(params: SearchParams): {
    sql: string;
    values: unknown[];
    candidates: number;
  } {
    const { mode, topK } = params;
    const candidates = Math.max(MIN_CANDIDATES, topK);
    const values: unknown[] = [];
    const bind = (value: unknown) => `$${values.push(value)}`;

    const hasFilter = params.filter && Object.keys(params.filter).length > 0;
    const filter = hasFilter ? `AND metadata @> ${bind(JSON.stringify(params.filter))}::jsonb` : '';

    const rankings: string[] = [];

    if (mode !== 'text') {
      if (!params.embedding) throw new Error(`Search mode "${mode}" needs an embedding`);
      this.assertDimensions(params.embedding);
      const vector = `${bind(pgvector.toSql(params.embedding))}::${this.vectorType}`;
      // The inner ORDER BY ... LIMIT is the shape the HNSW index can answer.
      rankings.push(`vector_hits AS (
        SELECT id, 1 - distance AS similarity, ROW_NUMBER() OVER (ORDER BY distance, id) AS rank
        FROM (
          SELECT id, embedding::${this.vectorType} <=> ${vector} AS distance
          FROM chunks
          WHERE embedding_model = ${this.modelLiteral} ${filter}
          ORDER BY embedding::${this.vectorType} <=> ${vector}
          LIMIT ${candidates}
        ) nearest
      )`);
    }

    if (mode !== 'vector') {
      if (!params.text) throw new Error(`Search mode "${mode}" needs a text`);
      const queryText = bind(params.text);
      const matches = `c.search_vector @@ t.query AND c.embedding_model = ${this.modelLiteral}`;
      // BM25 in two steps. PostgreSQL's own ts_rank ignores how rare a term is, so in a
      // question the common words drown the ones that matter (measured in the README).
      // 1. shortlist: chunks that match any term, by the summed IDF of the terms matched;
      // 2. text_hits: exact BM25, which must read term positions, only for the shortlist.
      rankings.push(`corpus AS MATERIALIZED (
        SELECT COUNT(*)::float8 AS size, AVG(text_length)::float8 AS average_length
        FROM chunks WHERE embedding_model = ${this.modelLiteral}
      ), terms AS MATERIALIZED (
        SELECT t.lexeme, t.query, LN(1 + (corpus.size - df.n + 0.5) / (df.n + 0.5)) AS idf
        FROM (
          SELECT lexeme, (${QUOTED_LEXEME})::tsquery AS query
          FROM unnest(to_tsvector('english', ${queryText}))
        ) t, corpus, LATERAL (SELECT COUNT(*) AS n FROM chunks c WHERE ${matches}) df
      ), shortlist AS MATERIALIZED (
        SELECT c.id
        FROM terms t JOIN chunks c ON ${matches} ${filter}
        GROUP BY c.id
        ORDER BY SUM(t.idf) DESC, c.id
        LIMIT ${Math.max(BM25_SHORTLIST, candidates)}
      ), text_hits AS (
        SELECT id, bm25, ROW_NUMBER() OVER (ORDER BY bm25 DESC, id) AS rank
        FROM (
          SELECT c.id, (
            SELECT SUM(t.idf * tf.n * (${BM25_K1} + 1) / (tf.n + ${BM25_K1} *
              (1 - ${BM25_B} + ${BM25_B} * c.text_length / corpus.average_length)))
            FROM unnest(c.search_vector) v
            JOIN terms t USING (lexeme), LATERAL (SELECT cardinality(v.positions) AS n) tf
          ) AS bm25
          FROM shortlist JOIN chunks c USING (id), corpus
          ORDER BY bm25 DESC, id
          LIMIT ${candidates}
        ) best
      )`);
    }

    const fused = {
      vector: `SELECT id, similarity AS score, rank AS vector_rank, NULL::bigint AS text_rank
               FROM vector_hits`,
      text: `SELECT id, bm25 AS score, NULL::bigint AS vector_rank, rank AS text_rank
             FROM text_hits`,
      hybrid: `SELECT id,
                 COALESCE(1.0 / (${RRF_K} + v.rank), 0) + COALESCE(1.0 / (${RRF_K} + t.rank), 0) AS score,
                 v.rank AS vector_rank, t.rank AS text_rank
               FROM vector_hits v FULL JOIN text_hits t USING (id)`,
    }[mode];

    const sql = `
      WITH ${rankings.join(', ')}, fused AS (${fused})
      SELECT c.id AS chunk_id, c.content, c.metadata, d.source, d.title,
             f.score::float8 AS score, f.vector_rank::int, f.text_rank::int
      FROM fused f
      JOIN chunks c ON c.id = f.id
      JOIN documents d ON d.id = c.document_id
      ORDER BY f.score DESC, f.vector_rank NULLS LAST, c.id
      LIMIT ${bind(topK)}`;

    return { sql, values, candidates };
  }

  private assertDimensions(embedding: number[]): void {
    if (embedding.length !== this.dimensions) {
      throw new Error(
        `Model "${this.model}" returned ${embedding.length} dimensions, expected ` +
          `${this.dimensions}. Set EMBEDDING_DIMENSIONS to match the model.`,
      );
    }
  }
}
