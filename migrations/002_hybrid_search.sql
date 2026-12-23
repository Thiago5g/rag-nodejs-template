-- Hybrid search, idempotent ingestion and more than one embedding model.

-- 1. Idempotent ingestion: one row per (source, embedding model), with a hash
--    that tells whether the file changed. Before this migration, ingesting a
--    file twice stored it twice, so keep only the newest copy.
ALTER TABLE documents ADD COLUMN embedding_model TEXT NOT NULL DEFAULT 'text-embedding-3-small';
ALTER TABLE documents ALTER COLUMN embedding_model DROP DEFAULT;
ALTER TABLE documents ADD COLUMN content_hash TEXT NOT NULL DEFAULT '';

DELETE FROM documents older USING documents newer
  WHERE older.source = newer.source AND older.id < newer.id;

CREATE UNIQUE INDEX documents_source_model_idx ON documents (source, embedding_model);

-- 2. More than one embedding model: vectors of different sizes share the column,
--    and each model gets its own partial HNSW index (see DocumentStore.ensureVectorIndex).
DROP INDEX IF EXISTS chunks_embedding_idx;
ALTER TABLE chunks ALTER COLUMN embedding TYPE vector;
ALTER TABLE chunks ALTER COLUMN embedding SET NOT NULL;
ALTER TABLE chunks ADD COLUMN embedding_model TEXT NOT NULL DEFAULT 'text-embedding-3-small';
ALTER TABLE chunks ALTER COLUMN embedding_model DROP DEFAULT;

-- 3. Full-text search next to the vectors, kept in sync by PostgreSQL itself.
ALTER TABLE chunks ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (to_tsvector('english', content)) STORED;
-- Chunk length in distinct words, which BM25 compares with the average. The
-- second index lets PostgreSQL compute that average without reading the table.
ALTER TABLE chunks ADD COLUMN text_length INTEGER
  GENERATED ALWAYS AS (length(to_tsvector('english', content))) STORED;
CREATE INDEX chunks_text_length_idx ON chunks (embedding_model, text_length);
CREATE INDEX chunks_search_vector_idx ON chunks USING gin (search_vector);
