import type { Db } from "../types.ts";
import { newId, nowIso } from "../ids.ts";
import type { MessageRow } from "../models.ts";

export interface CreateMessageInput {
  conversation_id: string;
  sender_id: string;
  client_message_id: string;
  kind?: string;
  body?: string | null;
  media_id?: string | null;
  reply_to_message_id?: string | null;
}

export async function createMessageIdempotent(db: Db, input: CreateMessageInput): Promise<{ message: MessageRow; created: boolean }> {
  const existing = await findMessageByClientId(db, input.sender_id, input.client_message_id);
  if (existing) return { message: existing, created: false };

  const row: MessageRow = {
    id: newId(),
    conversation_id: input.conversation_id,
    sender_id: input.sender_id,
    client_message_id: input.client_message_id,
    kind: input.kind ?? "text",
    body: input.body ?? null,
    media_id: input.media_id ?? null,
    reply_to_message_id: input.reply_to_message_id ?? null,
    created_at: nowIso(),
  };

  // ON CONFLICT is portable (SQLite + Postgres). No RETURNING to stay portable.
  await db.run(
    `INSERT INTO messages (id, conversation_id, sender_id, client_message_id, kind, body, media_id, reply_to_message_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(sender_id, client_message_id) DO NOTHING`,
    [row.id, row.conversation_id, row.sender_id, row.client_message_id, row.kind, row.body, row.media_id, row.reply_to_message_id, row.created_at],
  );

  const stored = await findMessageByClientId(db, input.sender_id, input.client_message_id);
  if (!stored) throw new Error("message insert failed");
  return { message: stored, created: stored.id === row.id };
}

export async function findMessageById(db: Db, id: string): Promise<MessageRow | null> {
  return db.queryOne<MessageRow>("SELECT * FROM messages WHERE id = ?", [id]);
}

export async function findMessageByClientId(
  db: Db,
  senderId: string,
  clientMessageId: string,
): Promise<MessageRow | null> {
  return db.queryOne<MessageRow>(
    "SELECT * FROM messages WHERE sender_id = ? AND client_message_id = ?",
    [senderId, clientMessageId],
  );
}

export interface ListMessagesInput {
  conversationId: string;
  limit?: number;
  beforeCreatedAt?: string;
  beforeId?: string;
}

export async function listMessages(db: Db, input: ListMessagesInput): Promise<MessageRow[]> {
  const limit = Math.max(1, Math.min(input.limit ?? 50, 200));
  if (input.beforeCreatedAt && input.beforeId) {
    return db.query<MessageRow>(
      `SELECT * FROM messages
       WHERE conversation_id = ? AND (created_at < ? OR (created_at = ? AND id < ?))
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
      [input.conversationId, input.beforeCreatedAt, input.beforeCreatedAt, input.beforeId, limit],
    );
  }
  return db.query<MessageRow>(
    `SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    [input.conversationId, limit],
  );
}
