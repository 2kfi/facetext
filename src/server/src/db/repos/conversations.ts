import type { Db } from "../types.ts";
import { newId, nowIso } from "../ids.ts";
import type { ConversationKind, ConversationMemberRow, ConversationRow } from "../models.ts";

export interface CreateConversationInput {
  kind: ConversationKind;
  title?: string | null;
  created_by: string;
  memberIds: string[]; // must include creator
}

export async function createConversation(db: Db, input: CreateConversationInput): Promise<ConversationRow> {
  const now = nowIso();
  const row: ConversationRow = {
    id: newId(),
    kind: input.kind,
    title: input.title ?? null,
    created_by: input.created_by,
    created_at: now,
    updated_at: now,
  };
  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO conversations (id, kind, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [row.id, row.kind, row.title, row.created_by, row.created_at, row.updated_at],
    );
    const uniq = [...new Set(input.memberIds)];
    for (const userId of uniq) {
      await tx.run(
        `INSERT INTO conversation_members (conversation_id, user_id, role, nickname_override, last_read_at, joined_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [row.id, userId, userId === input.created_by ? "owner" : "member", null, null, now],
      );
    }
    if (input.kind === "dm") {
      const pair = uniq.slice().sort();
      const a = pair[0];
      const b = pair[1];
      if (a && b && a !== b) {
        await tx.run(`INSERT INTO dm_pairs (user_low, user_high, conversation_id) VALUES (?, ?, ?)`, [a, b, row.id]);
      }
    }
  });
  return row;
}

export async function findConversationById(db: Db, id: string): Promise<ConversationRow | null> {
  return db.queryOne<ConversationRow>("SELECT * FROM conversations WHERE id = ?", [id]);
}

export async function listConversationsForUser(db: Db, userId: string): Promise<ConversationRow[]> {
  return db.query<ConversationRow>(
    `SELECT c.* FROM conversations c
     JOIN conversation_members m ON m.conversation_id = c.id
     WHERE m.user_id = ?
     ORDER BY c.updated_at DESC`,
    [userId],
  );
}

export async function addMember(
  db: Db,
  conversationId: string,
  userId: string,
  role: string = "member",
): Promise<ConversationMemberRow> {
  const row: ConversationMemberRow = {
    conversation_id: conversationId,
    user_id: userId,
    role,
    nickname_override: null,
    last_read_at: null,
    joined_at: nowIso(),
  };
  await db.run(
    `INSERT INTO conversation_members (conversation_id, user_id, role, nickname_override, last_read_at, joined_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [row.conversation_id, row.user_id, row.role, row.nickname_override, row.last_read_at, row.joined_at],
  );
  return row;
}

export async function removeMember(db: Db, conversationId: string, userId: string): Promise<boolean> {
  const r = await db.run(
    `DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?`,
    [conversationId, userId],
  );
  return r.changes > 0;
}

export async function findMember(
  db: Db,
  conversationId: string,
  userId: string,
): Promise<ConversationMemberRow | null> {
  return db.queryOne<ConversationMemberRow>(
    `SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?`,
    [conversationId, userId],
  );
}

export async function listMembers(db: Db, conversationId: string): Promise<ConversationMemberRow[]> {
  return db.query<ConversationMemberRow>(
    `SELECT * FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at ASC`,
    [conversationId],
  );
}

export async function updateMember(
  db: Db,
  conversationId: string,
  userId: string,
  patch: { nickname_override?: string | null; last_read_at?: string | null; role?: string },
): Promise<ConversationMemberRow | null> {
  const existing = await findMember(db, conversationId, userId);
  if (!existing) return null;
  const next: ConversationMemberRow = {
    ...existing,
    nickname_override: patch.nickname_override !== undefined ? patch.nickname_override : existing.nickname_override,
    last_read_at: patch.last_read_at !== undefined ? patch.last_read_at : existing.last_read_at,
    role: patch.role !== undefined ? patch.role : existing.role,
  };
  await db.run(
    `UPDATE conversation_members SET nickname_override = ?, last_read_at = ?, role = ? WHERE conversation_id = ? AND user_id = ?`,
    [next.nickname_override, next.last_read_at, next.role, conversationId, userId],
  );
  return next;
}

export async function touchConversation(db: Db, conversationId: string, at: string = nowIso()): Promise<void> {
  await db.run(`UPDATE conversations SET updated_at = ? WHERE id = ?`, [at, conversationId]);
}
