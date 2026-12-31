import type { Db } from "../types.ts";
import { newId, nowIso } from "../ids.ts";
import type { UserRow } from "../models.ts";

export interface CreateUserInput {
  username: string;
  password_hash: string;
  display_name?: string | null;
}

export async function createUser(db: Db, input: CreateUserInput): Promise<UserRow> {
  const now = nowIso();
  const row: UserRow = {
    id: newId(),
    username: input.username,
    password_hash: input.password_hash,
    display_name: input.display_name ?? null,
    avatar_media_id: null,
    created_at: now,
    updated_at: now,
  };
  await db.run(
    `INSERT INTO users (id, username, password_hash, display_name, avatar_media_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.username, row.password_hash, row.display_name, row.avatar_media_id, row.created_at, row.updated_at],
  );
  return row;
}

export async function findUserById(db: Db, id: string): Promise<UserRow | null> {
  return db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
}

export async function findUserByUsername(db: Db, username: string): Promise<UserRow | null> {
  return db.queryOne<UserRow>("SELECT * FROM users WHERE username = ?", [username]);
}

export async function updateUserProfile(
  db: Db,
  id: string,
  patch: { display_name?: string | null; avatar_media_id?: string | null },
): Promise<UserRow | null> {
  const existing = await findUserById(db, id);
  if (!existing) return null;
  const next: UserRow = {
    ...existing,
    display_name: patch.display_name !== undefined ? patch.display_name : existing.display_name,
    avatar_media_id: patch.avatar_media_id !== undefined ? patch.avatar_media_id : existing.avatar_media_id,
    updated_at: nowIso(),
  };
  await db.run(
    `UPDATE users SET display_name = ?, avatar_media_id = ?, updated_at = ? WHERE id = ?`,
    [next.display_name, next.avatar_media_id, next.updated_at, id],
  );
  return next;
}
