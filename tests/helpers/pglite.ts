import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import type { Database, QueryRunner } from '../../src/db/connection.js';

/** PostgreSQL + pgvector in WASM, in memory: real SQL with nothing to install. */
export class PGliteDatabase implements Database {
  private db = new PGlite({ extensions: { vector } });

  async query<T>(sql: string, params: unknown[] = []): Promise<{ rows: T[] }> {
    const { rows } = await this.db.query<T>(sql, params);
    return { rows };
  }

  async exec(sql: string): Promise<void> {
    await this.db.exec(sql);
  }

  async transaction<T>(fn: (tx: QueryRunner) => Promise<T>): Promise<T> {
    return (await this.db.transaction((tx) =>
      fn({
        query: async <R>(sql: string, params: unknown[] = []) => {
          const { rows } = await tx.query<R>(sql, params);
          return { rows };
        },
      }),
    )) as T;
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}
