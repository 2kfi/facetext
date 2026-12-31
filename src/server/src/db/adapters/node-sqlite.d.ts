// Shim for node:sqlite types when @types/node doesn't include them.
// shortcut: minimal surface used by this project; remove if @types/node covers node:sqlite.
declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string, options?: unknown);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
  export class StatementSync {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  }
}
