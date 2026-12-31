import pg from "pg";
import type { Db, Row, SqlParams } from "../types.ts";
import { splitStatements, toPgPlaceholders } from "../sql.ts";

type PgQueryable = Pick<pg.Pool, "query"> | Pick<pg.PoolClient, "query">;

class PgTx implements Db {
  readonly kind = "postgres" as const;
  private readonly client: PgQueryable;
  constructor(client: PgQueryable) {
    this.client = client;
  }

  async exec(sql: string): Promise<void> {
    for (const s of splitStatements(sql)) await this.client.query(s);
  }

  async query<T = Row>(sql: string, params: SqlParams = []): Promise<T[]> {
    const r = await this.client.query(toPgPlaceholders(sql), params as unknown[]);
    return r.rows as T[];
  }

  async queryOne<T = Row>(sql: string, params: SqlParams = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async run(sql: string, params: SqlParams = []): Promise<{ changes: number }> {
    const r = await this.client.query(toPgPlaceholders(sql), params as unknown[]);
    return { changes: r.rowCount ?? 0 };
  }

  async close(): Promise<void> {
    // tx shares client; no-op
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    // shortcut: nested transaction not supported, keep simple
    return fn(this);
  }
}

export class PgAdapter implements Db {
  readonly kind = "postgres" as const;
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({ connectionString });
  }

  async exec(sql: string): Promise<void> {
    for (const s of splitStatements(sql)) await this.pool.query(s);
  }

  async query<T = Row>(sql: string, params: SqlParams = []): Promise<T[]> {
    const r = await this.pool.query(toPgPlaceholders(sql), params as unknown[]);
    return r.rows as T[];
  }

  async queryOne<T = Row>(sql: string, params: SqlParams = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async run(sql: string, params: SqlParams = []): Promise<{ changes: number }> {
    const r = await this.pool.query(toPgPlaceholders(sql), params as unknown[]);
    return { changes: r.rowCount ?? 0 };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(new PgTx(client));
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
}

export function openPostgres(connectionString: string): Db {
  return new PgAdapter(connectionString);
}
