export type SqlParams = readonly unknown[];

export type Row = Record<string, unknown>;

export interface Db {
  readonly kind: "postgres" | "sqlite";
  exec(sql: string): Promise<void>;
  query<T = Row>(sql: string, params?: SqlParams): Promise<T[]>;
  queryOne<T = Row>(sql: string, params?: SqlParams): Promise<T | null>;
  run(sql: string, params?: SqlParams): Promise<{ changes: number }>;
  close(): Promise<void>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}
