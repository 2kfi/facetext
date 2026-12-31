import type { Db } from "../types.ts";
import { newId, nowIso } from "../ids.ts";
import type { AuthSessionRow } from "../models.ts";

export interface CreateSessionInput {
  user_id: string;
  token_hash: string;
  expires_at: string;
}

export async function createSession(db: Db, input: CreateSessionInput): Promise<AuthSessionRow> {
  const row: AuthSessionRow = {
    id: newId(),
    user_id: input.user_id,
    token_hash: input.token_hash,
    expires_at: input.expires_at,
    created_at: nowIso(),
    revoked_at: null,
  };
  await db.run(
    `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [row.id, row.user_id, row.token_hash, row.expires_at, row.created_at, row.revoked_at],
  );
  return row;
}

export async function findSessionByTokenHash(db: Db, tokenHash: string): Promise<AuthSessionRow | null> {
  return db.queryOne<AuthSessionRow>("SELECT * FROM auth_sessions WHERE token_hash = ?", [tokenHash]);
}

export async function findActiveSessionByTokenHash(
  db: Db,
  tokenHash: string,
  now: string = nowIso(),
): Promise<AuthSessionRow | null> {
  return db.queryOne<AuthSessionRow>(
    `SELECT * FROM auth_sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
    [tokenHash, now],
  );
}

export async function revokeSession(db: Db, id: string): Promise<boolean> {
  const r = await db.run(
    `UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
    [nowIso(), id],
  );
  return r.changes > 0;
}

export async function revokeSessionsForUser(db: Db, userId: string): Promise<number> {
  const r = await db.run(
    `UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
    [nowIso(), userId],
  );
  return r.changes;
}
