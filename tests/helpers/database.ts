import { randomBytes } from 'node:crypto';
import { PostgresDatabase, type Database } from '../../src/db/connection.js';
import { PGliteDatabase } from './pglite.js';

/**
 * An empty database. PGlite by default; with TEST_DATABASE_URL, a new database
 * on that server, dropped on close, so existing data is never touched.
 */
export async function createTestDatabase(): Promise<Database> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return new PGliteDatabase();

  const name = `rag_test_${randomBytes(6).toString('hex')}`;
  const admin = new PostgresDatabase(url);
  await admin.exec(`CREATE DATABASE ${name}`);

  const testUrl = new URL(url);
  testUrl.pathname = `/${name}`;
  const db = new PostgresDatabase(testUrl.href);
  const close = db.close.bind(db);
  db.close = async () => {
    await close();
    await admin.exec(`DROP DATABASE ${name}`);
    await admin.close();
  };
  return db;
}
