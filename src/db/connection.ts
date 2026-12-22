import pg from 'pg';

export interface QueryRunner {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/**
 * The few database operations this project needs. Production uses a `pg` pool;
 * tests and evals use PGlite (PostgreSQL + pgvector compiled to WASM), so the
 * same SQL runs in both.
 */
export interface Database extends QueryRunner {
  /** Run a script that may contain several statements. */
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: QueryRunner) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class PostgresDatabase implements Database {
  private pool: pg.Pool;

  constructor(databaseUrl: string) {
    this.pool = new pg.Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    // Without a listener, an error on an idle connection would crash the process.
    this.pool.on('error', () => {});
  }

  async query<T>(sql: string, params: unknown[] = []): Promise<{ rows: T[] }> {
    const { rows } = await this.pool.query(sql, params);
    return { rows: rows as T[] };
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async transaction<T>(fn: (tx: QueryRunner) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn({
        query: async <R>(sql: string, params: unknown[] = []) => {
          const { rows } = await client.query(sql, params);
          return { rows: rows as R[] };
        },
      });
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
