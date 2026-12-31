import type { Db } from "../db/types.ts";
import type { ErrorEnvelope, ReactionDTO } from "../../../shared/api.ts";
import { authenticateBearer } from "../auth/service.ts";
import { findConversationById, findMember } from "../db/repos/conversations.ts";
import { findMessageById } from "../db/repos/messages.ts";
import { newId, nowIso } from "../db/ids.ts";

export type ServiceResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: ErrorEnvelope };

type ReactionRow = {
  id: string;
  message_id: string;
  user_id: string;
  emoji: string;
  created_at: string;
};

function err(
  status: number,
  code: string,
  message: string,
  fieldErrors?: Record<string, string[]>,
): ServiceResult<never> {
  return { ok: false, status, error: fieldErrors ? { code, message, fieldErrors } : { code, message } };
}

function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

function toDTO(row: ReactionRow): ReactionDTO {
  return {
    messageId: row.message_id,
    userId: row.user_id,
    emoji: row.emoji,
    createdAt: row.created_at,
  };
}

function normalizeEmoji(raw: unknown): ServiceResult<string> {
  if (typeof raw !== "string") {
    return err(400, "validation_error", "Invalid reaction.", { emoji: ["Emoji is required."] });
  }
  const emoji = raw.trim();
  if (!emoji) return err(400, "validation_error", "Invalid reaction.", { emoji: ["Emoji is required."] });
  // Bound size (emoji sequences can be a few codepoints). Keep small to prevent abuse.
  if ([...emoji].length > 16 || emoji.length > 64) {
    return err(400, "validation_error", "Invalid reaction.", { emoji: ["Emoji is too long."] });
  }
  return { ok: true, value: emoji };
}

async function ensureMessageMember(
  db: Db,
  messageId: string,
  userId: string,
): Promise<ServiceResult<{ conversationId: string }>> {
  const msg = await findMessageById(db, messageId);
  if (!msg) return err(404, "not_found", "Message not found.");
  const convo = await findConversationById(db, msg.conversation_id);
  if (!convo) return err(404, "not_found", "Conversation not found.");
  const member = await findMember(db, msg.conversation_id, userId);
  if (!member) return err(403, "forbidden", "You are not a member of this conversation.");
  return { ok: true, value: { conversationId: msg.conversation_id } };
}

export async function setReaction(
  db: Db,
  authHeader: string | undefined,
  messageId: unknown,
  body: unknown,
): Promise<ServiceResult<{ reaction: ReactionDTO }>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(messageId)) return err(400, "validation_error", "Invalid message id.", { messageId: ["Must be a UUID."] });
  const access = await ensureMessageMember(db, messageId, auth.value.user.id);
  if (!access.ok) return access;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return err(400, "validation_error", "Invalid JSON body.");
  }
  const emojiRes = normalizeEmoji((body as Record<string, unknown>).emoji);
  if (!emojiRes.ok) return emojiRes;

  const now = nowIso();
  const existing = await db.queryOne<ReactionRow>(
    "SELECT * FROM reactions WHERE message_id = ? AND user_id = ?",
    [messageId, auth.value.user.id],
  );
  if (existing) {
    await db.run("UPDATE reactions SET emoji = ?, created_at = ? WHERE id = ?", [emojiRes.value, now, existing.id]);
    const updated = await db.queryOne<ReactionRow>("SELECT * FROM reactions WHERE id = ?", [existing.id]);
    if (!updated) return err(500, "internal_error", "Failed to update reaction.");
    return { ok: true, value: { reaction: toDTO(updated) } };
  }

  const row: ReactionRow = {
    id: newId(),
    message_id: messageId,
    user_id: auth.value.user.id,
    emoji: emojiRes.value,
    created_at: now,
  };
  try {
    await db.run(
      "INSERT INTO reactions (id, message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?, ?)",
      [row.id, row.message_id, row.user_id, row.emoji, row.created_at],
    );
  } catch (e) {
    // Race: unique (message_id,user_id) — fall back to update.
    const msg = e instanceof Error ? e.message : String(e);
    if (/unique|constraint/i.test(msg)) {
      await db.run("UPDATE reactions SET emoji = ?, created_at = ? WHERE message_id = ? AND user_id = ?", [emojiRes.value, now, messageId, auth.value.user.id]);
      const updated = await db.queryOne<ReactionRow>("SELECT * FROM reactions WHERE message_id = ? AND user_id = ?", [messageId, auth.value.user.id]);
      if (updated) return { ok: true, value: { reaction: toDTO(updated) } };
    }
    throw e;
  }
  return { ok: true, value: { reaction: toDTO(row) } };
}

export async function clearReaction(
  db: Db,
  authHeader: string | undefined,
  messageId: unknown,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(messageId)) return err(400, "validation_error", "Invalid message id.", { messageId: ["Must be a UUID."] });
  const access = await ensureMessageMember(db, messageId, auth.value.user.id);
  if (!access.ok) return access;
  const r = await db.run("DELETE FROM reactions WHERE message_id = ? AND user_id = ?", [messageId, auth.value.user.id]);
  return { ok: true, value: { deleted: r.changes > 0 } };
}

export async function listReactionsForMessage(
  db: Db,
  authHeader: string | undefined,
  messageId: unknown,
): Promise<ServiceResult<{ items: ReactionDTO[] }>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(messageId)) return err(400, "validation_error", "Invalid message id.", { messageId: ["Must be a UUID."] });
  const access = await ensureMessageMember(db, messageId, auth.value.user.id);
  if (!access.ok) return access;
  const rows = await db.query<ReactionRow>(
    "SELECT * FROM reactions WHERE message_id = ? ORDER BY created_at ASC, id ASC",
    [messageId],
  );
  return { ok: true, value: { items: rows.map(toDTO) } };
}

export async function listReactionsForConversation(
  db: Db,
  authHeader: string | undefined,
  conversationId: unknown,
): Promise<ServiceResult<{ items: ReactionDTO[] }>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(conversationId)) {
    return err(400, "validation_error", "Invalid conversation id.", { conversationId: ["Must be a UUID."] });
  }
  const convo = await findConversationById(db, conversationId);
  if (!convo) return err(404, "not_found", "Conversation not found.");
  const member = await findMember(db, conversationId, auth.value.user.id);
  if (!member) return err(403, "forbidden", "You are not a member of this conversation.");
  const rows = await db.query<ReactionRow>(
    `SELECT r.* FROM reactions r
     JOIN messages m ON m.id = r.message_id
     WHERE m.conversation_id = ?
     ORDER BY r.created_at ASC, r.id ASC`,
    [conversationId],
  );
  return { ok: true, value: { items: rows.map(toDTO) } };
}
