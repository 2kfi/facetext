import type { Db } from "../db/types.ts";
import type { UserRow } from "../db/models.ts";
import type { UserDTO } from "../../../shared/api.ts";
import { findUserById } from "../db/repos/users.ts";
import { toUserDTO } from "../auth/service.ts";

export const MAX_SEARCH_RESULTS = 10;

// Repo has no prefix search; query through Db so it stays portable
// (adapters rewrite ? placeholders for Postgres). Only DTO columns are
// selected, so password_hash never leaves the DB layer.
export async function searchUsersByUsernamePrefix(db: Db, prefix: string): Promise<UserDTO[]> {
  if (prefix.length === 0) return [];
  const escaped = prefix.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
  const rows = await db.query<UserRow>(
    `SELECT id, username, display_name, avatar_media_id, created_at, updated_at
     FROM users
     WHERE LOWER(username) LIKE LOWER(?) ESCAPE '\\'
     ORDER BY LOWER(username)
     LIMIT ${MAX_SEARCH_RESULTS}`,
    [`${escaped}%`],
  );
  return rows.map(toUserDTO);
}

export async function getUserById(db: Db, id: string): Promise<UserDTO | null> {
  const user = await findUserById(db, id);
  return user ? toUserDTO(user) : null;
}
