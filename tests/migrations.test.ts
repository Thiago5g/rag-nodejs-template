import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrations.js';
import { DocumentStore } from '../src/store/document-store.js';
import { createTestDatabase } from './helpers/database.js';

let db: Database;
beforeEach(async () => {
  db = await createTestDatabase();
});
afterEach(() => db.close());

it('applies each migration once', async () => {
  expect(await runMigrations(db)).toEqual(['001_init.sql', '002_hybrid_search.sql']);
  expect(await runMigrations(db)).toEqual([]);
});

it('upgrades a version 1 database, keeping the newest copy of duplicated documents', async () => {
  // Version 1 did not track migrations and stored a file again on every ingestion.
  await db.exec(readFileSync('migrations/001_init.sql', 'utf-8'));
  const embedding = JSON.stringify([1, ...Array<number>(1535).fill(0)]);
  for (const content of ['old copy', 'new copy']) {
    await db.query(`INSERT INTO documents (source, title) VALUES ('guide.md', 'Guide')`);
    await db.query(
      `INSERT INTO chunks (document_id, content, chunk_index, embedding)
       SELECT MAX(id), $1, 0, $2::vector FROM documents`,
      [content, embedding],
    );
  }

  await runMigrations(db);

  const store = new DocumentStore(db, 'text-embedding-3-small', 1536);
  const results = await store.search({ mode: 'text', text: 'copy', topK: 5 });
  expect(results.map((r) => r.content)).toEqual(['new copy']);
});
