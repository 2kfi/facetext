import { DatabaseSync } from "node:sqlite";
import type { Db, Row, SqlParams } from "../types.ts";

type SqliteDb = DatabaseSync;

class SqliteTx implements Db {
  readonly kind = "sqlite" as const;
  private readonly db: SqliteDb;
  constructor(db: SqliteDb) {
    this.db = db;
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async query<T = Row>(sql: string, params: SqlParams = []): Promise<T[]> {
    return this.db.prepare(sql).all(...(params as Array<string | number | null>)) as unknown as T[];
  }

  async queryOne<T = Row>(sql: string, params: SqlParams = []): Promise<T | null> {
    const row = this.db.prepare(sql).get(...(params as Array<string | number | null>)) as unknown as T | undefined;
    return row ?? null;
  }

  async run(sql: string, params: SqlParams = []): Promise<{ changes: number }> {
    const r = this.db.prepare(sql).run(...(params as Array<string | number | null>));
    return { changes: Number(r.changes) };
  }

  async close(): Promise<void> {
    // tx shares the underlying connection; no-op
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    // shortcut: nested transaction not supported, keep simple
    return fn(this);
  }
}

export class SqliteAdapter implements Db {
  readonly kind = "sqlite" as const;
  private readonly db: SqliteDb;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA journal_mode = WAL;");
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async query<T = Row>(sql: string, params: SqlParams = []): Promise<T[]> {
    return this.db.prepare(sql).all(...(params as Array<string | number | null>)) as unknown as T[];
  }

  async queryOne<T = Row>(sql: string, params: SqlParams = []): Promise<T | null> {
    const row = this.db.prepare(sql).get(...(params as Array<string | number | null>)) as unknown as T | undefined;
    return row ?? null;
  }

  async run(sql: string, params: SqlParams = []): Promise<{ changes: number }> {
    const r = this.db.prepare(sql).run(...(params as Array<string | number | null>));
    return { changes: Number(r.changes) };
  }

  async close(): Promise<void> {
    this.db.close();
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    this.db.exec("BEGIN");
    try {
      const out = await fn(new SqliteTx(this.db));
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}

export function openSqlite(path: string): Db {
  return new SqliteAdapter(path);
}
