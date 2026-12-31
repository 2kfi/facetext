import type { Db } from "../types.ts";
import { newId, nowIso } from "../ids.ts";
import type { NoteRow } from "../models.ts";

export interface CreateNoteInput {
  user_id: string;
  body: string;
  expires_at: string;
}

export async function createNote(db: Db, input: CreateNoteInput): Promise<NoteRow> {
  const row: NoteRow = {
    id: newId(),
    user_id: input.user_id,
    body: input.body,
    expires_at: input.expires_at,
    created_at: nowIso(),
  };
  await db.run(
    `INSERT INTO notes (id, user_id, body, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
    [row.id, row.user_id, row.body, row.expires_at, row.created_at],
  );
  return row;
}

export async function findActiveNoteForUser(
  db: Db,
  userId: string,
  now: string = nowIso(),
): Promise<NoteRow | null> {
  return db.queryOne<NoteRow>(
    `SELECT * FROM notes WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 1`,
    [userId, now],
  );
}

export async function listActiveNotesForUsers(
  db: Db,
  userIds: string[],
  now: string = nowIso(),
): Promise<NoteRow[]> {
  if (userIds.length === 0) return [];
  // Portable approach: query per user avoided by simple IN + filter in app? No, keep it simple.
  // shortcut: small IN list built as placeholders; fine for inbox-sized batches.
  const ph = userIds.map(() => "?").join(", ");
  const rows = await db.query<NoteRow>(
    `SELECT * FROM notes WHERE user_id IN (${ph}) AND expires_at > ? ORDER BY created_at DESC`,
    [...userIds, now],
  );
  // one active note per user: keep latest per user
  const seen = new Set<string>();
  const out: NoteRow[] = [];
  for (const r of rows) {
    if (seen.has(r.user_id)) continue;
    seen.add(r.user_id);
    out.push(r);
  }
  return out;
}

export async function deleteNote(db: Db, id: string, userId: string): Promise<boolean> {
  const r = await db.run(`DELETE FROM notes WHERE id = ? AND user_id = ?`, [id, userId]);
  return r.changes > 0;
}
