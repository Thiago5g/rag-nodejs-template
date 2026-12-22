import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database } from './connection.js';

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../migrations',
);

/** Arbitrary constant: makes processes that start together migrate one at a time. */
const MIGRATION_LOCK_ID = 727_274;

/**
 * Apply the SQL files in `migrations/` that this database has not seen yet.
 * Each file runs once, in its own transaction. Returns the files applied.
 */
export async function runMigrations(db: Database): Promise<string[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied: string[] = [];
  for (const file of files) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8');
    // One multi-statement script, because the lock must cover "check, then apply".
    const name = `'${file.replaceAll("'", "''")}'`;
    const before = await countApplied(db);
    await db.exec(`
      BEGIN;
      SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_ID});
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      DO $migration$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE name = ${name}) THEN
          EXECUTE $sql$${sql}$sql$;
          INSERT INTO schema_migrations (name) VALUES (${name});
        END IF;
      END
      $migration$;
      COMMIT;
    `);
    if ((await countApplied(db)) > before) applied.push(file);
  }
  return applied;
}

async function countApplied(db: Database): Promise<number> {
  const exists = await db.query<{ found: boolean }>(
    `SELECT to_regclass('schema_migrations') IS NOT NULL AS found`,
  );
  if (!exists.rows[0].found) return 0;
  const { rows } = await db.query<{ n: number }>(
    'SELECT COUNT(*)::int AS n FROM schema_migrations',
  );
  return rows[0].n;
}
