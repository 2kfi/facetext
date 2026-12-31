import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Db } from "./types.ts";
import { splitStatements } from "./sql.ts";

const MIGRATIONS_TABLE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
)`;

export async function migrate(db: Db, migrationsDir: string): Promise<string[]> {
  await runScript(db, MIGRATIONS_TABLE);

  const files = (await readdir(migrationsDir))
    .filter((f) => /^\d+.*\.sql$/.test(f))
    .sort();

  const applied: string[] = [];
  for (const file of files) {
    const seen = await db.queryOne<{ id: string }>(
      "SELECT id FROM schema_migrations WHERE id = ?",
      [file],
    );
    if (seen) continue;

    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    await db.transaction(async (tx) => {
      await runScript(tx, sql);
      await tx.run(
        "INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)",
        [file, new Date().toISOString()],
      );
    });
    applied.push(file);
  }
  return applied;
}

async function runScript(db: Db, sql: string): Promise<void> {
  for (const stmt of splitStatements(sql)) {
    await db.exec(stmt);
  }
}
