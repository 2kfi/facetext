import type { Db } from "../db/types.ts";
import type { MessageRow, ConversationRow, MediaAssetRow } from "../db/models.ts";
import type { ErrorEnvelope, MessageDTO, SendMessageRequest, CursorPage } from "../../../shared/api.ts";
import { isSendMessageRequest } from "../../../shared/api.ts";
import { authenticateBearer } from "../auth/service.ts";
import { findConversationById, findMember, touchConversation } from "../db/repos/conversations.ts";
import { createMessageIdempotent, findMessageById, listMessages, NotConversationMemberError } from "../db/repos/messages.ts";
import { findMediaAssetById } from "../db/repos/media.ts";

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; status: number; error: ErrorEnvelope };

const MAX_BODY_LEN = 4000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function err(status: number, code: string, message: string, fieldErrors?: Record<string, string[]>): ServiceResult<never> {
  return { ok: false, status, error: fieldErrors ? { code, message, fieldErrors } : { code, message } };
}

function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

export function toMessageDTO(row: MessageRow): MessageDTO {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    clientMessageId: row.client_message_id,
    body: row.body,
    mediaId: row.media_id,
    replyToMessageId: row.reply_to_message_id,
    createdAt: row.created_at,
  };
}

export function validateSendMessageRequest(input: unknown): ServiceResult<SendMessageRequest> {
  if (!isSendMessageRequest(input)) {
    return err(400, "validation_error", "Invalid message payload.", {
      body: ["Expected conversationId, clientMessageId (UUIDs), optional body/mediaId/replyToMessageId."],
    });
  }
  const body = input.body;
  const mediaId = input.mediaId ?? null;
  const replyToMessageId = input.replyToMessageId ?? null;

  if (body !== undefined && body !== null && typeof body !== "string") {
    return err(400, "validation_error", "Invalid message body.", { body: ["Body must be a string or null."] });
  }
  const rawBody = typeof body === "string" ? body : null;
  if (rawBody !== null && rawBody.length > MAX_BODY_LEN) {
    return err(400, "validation_error", "Message body is too long.", { body: [`Body must be at most ${MAX_BODY_LEN} characters.`] });
  }
  const normalizedBody = rawBody !== null && rawBody.trim().length > 0 ? rawBody : null;
  const hasBody = normalizedBody !== null;
  const hasMedia = mediaId !== null;
  if (!hasBody && !hasMedia) {
    return err(400, "validation_error", "Message must include non-empty body or mediaId.", {
      body: ["Provide a non-empty body or a mediaId."],
    });
  }

  return {
    ok: true,
    value: {
      conversationId: input.conversationId,
      clientMessageId: input.clientMessageId,
      body: normalizedBody,
      mediaId,
      replyToMessageId,
    },
  };
}

async function ensureMember(db: Db, conversationId: string, userId: string): Promise<ServiceResult<ConversationRow>> {
  const convo = await findConversationById(db, conversationId);
  if (!convo) return err(404, "not_found", "Conversation not found.");
  const member = await findMember(db, conversationId, userId);
  if (!member) return err(403, "forbidden", "You are not a member of this conversation.");
  return { ok: true, value: convo };
}

async function validateReplyTarget(
  db: Db,
  conversationId: string,
  replyToMessageId: string,
): Promise<ServiceResult<MessageRow>> {
  const target = await findMessageById(db, replyToMessageId);
  if (!target) return err(400, "validation_error", "Reply target message not found.", { replyToMessageId: ["Message not found."] });
  if (target.conversation_id !== conversationId) {
    return err(400, "validation_error", "Reply target is not in this conversation.", { replyToMessageId: ["Message belongs to a different conversation."] });
  }
  return { ok: true, value: target };
}

async function validateMedia(
  db: Db,
  mediaId: string,
  senderId: string,
): Promise<ServiceResult<MediaAssetRow>> {
  const media = await findMediaAssetById(db, mediaId);
  if (!media) return err(400, "validation_error", "Media not found.", { mediaId: ["Media not found."] });
  if (media.owner_id !== senderId) {
    // Do not leak other users' media existence details beyond ownership failure.
    return err(403, "forbidden", "You do not own this media.");
  }
  if (media.status !== "ready") {
    return err(400, "validation_error", "Media is not ready.", { mediaId: ["Media must be uploaded and ready before sending."] });
  }
  return { ok: true, value: media };
}

export type SendMessageResult = { message: MessageDTO; created: boolean };

export async function sendMessage(
  db: Db,
  authHeader: string | undefined,
  rawBody: unknown,
): Promise<ServiceResult<SendMessageResult>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  const senderId = auth.value.user.id;

  const parsed = validateSendMessageRequest(rawBody);
  if (!parsed.ok) return parsed;
  const req = parsed.value;

  const membership = await ensureMember(db, req.conversationId, senderId);
  if (!membership.ok) return membership;

  if (req.replyToMessageId) {
    const reply = await validateReplyTarget(db, req.conversationId, req.replyToMessageId);
    if (!reply.ok) return reply;
  }

  if (req.mediaId) {
    const media = await validateMedia(db, req.mediaId, senderId);
    if (!media.ok) return media;
  }

  // Idempotency: repo enforces unique (sender_id, client_message_id). If an existing
  // row exists, return it as the original stored message (no second row).
  // Guard against clientMessageId reuse across different conversations by the same sender.
  let result;
  try {
    result = await createMessageIdempotent(db, {
      conversation_id: req.conversationId,
      sender_id: senderId,
      client_message_id: req.clientMessageId,
      kind: req.mediaId ? (req.body && req.body.trim().length > 0 ? "media_text" : "media") : "text",
      body: req.body ?? null,
      media_id: req.mediaId ?? null,
      reply_to_message_id: req.replyToMessageId ?? null,
    });
  } catch (e) {
    if (e instanceof NotConversationMemberError) {
      return err(403, "forbidden", "You are not a member of this conversation.");
    }
    throw e;
  }

  if (result.message.conversation_id !== req.conversationId) {
    return err(409, "client_message_id_conflict", "clientMessageId was already used for a different conversation.");
  }

  if (result.created) {
    await touchConversation(db, req.conversationId, result.message.created_at);
  }

  return { ok: true, value: { message: toMessageDTO(result.message), created: result.created } };
}

export interface ListConversationMessagesInput {
  conversationId: unknown;
  cursor?: unknown;
  limit?: unknown;
}

export async function getConversationMessages(
  db: Db,
  authHeader: string | undefined,
  input: ListConversationMessagesInput,
): Promise<ServiceResult<CursorPage<MessageDTO>>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  const userId = auth.value.user.id;

  if (typeof input.conversationId !== "string" || !isUuid(input.conversationId)) {
    return err(400, "validation_error", "conversationId is required.", { conversationId: ["Must be a UUID."] });
  }
  const conversationId = input.conversationId;

  const membership = await ensureMember(db, conversationId, userId);
  if (!membership.ok) return membership;

  let beforeCreatedAt: string | undefined;
  let beforeId: string | undefined;
  if (input.cursor !== undefined && input.cursor !== null && input.cursor !== "") {
    if (typeof input.cursor !== "string" || !isUuid(input.cursor)) {
      return err(400, "validation_error", "Invalid cursor.", { cursor: ["Cursor must be a message UUID."] });
    }
    const cursorMsg = await findMessageById(db, input.cursor);
    if (!cursorMsg || cursorMsg.conversation_id !== conversationId) {
      return err(400, "validation_error", "Invalid cursor.", { cursor: ["Cursor message not found in this conversation."] });
    }
    beforeCreatedAt = cursorMsg.created_at;
    beforeId = cursorMsg.id;
  }

  let limit = DEFAULT_LIMIT;
  if (input.limit !== undefined && input.limit !== null && input.limit !== "") {
    const n = typeof input.limit === "number" ? input.limit : typeof input.limit === "string" ? Number(input.limit) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
      return err(400, "validation_error", "Invalid limit.", { limit: [`Must be an integer between 1 and ${MAX_LIMIT}.`] });
    }
    limit = n;
  }

  // Fetch one extra to detect next page. Repo caps at 200 internally; we cap at MAX_LIMIT.
  const rows = await listMessages(db, {
    conversationId,
    limit: limit + 1,
    ...(beforeCreatedAt && beforeId ? { beforeCreatedAt, beforeId } : {}),
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? pageRows[pageRows.length - 1]!.id : null;

  return {
    ok: true,
    value: {
      items: pageRows.map(toMessageDTO),
      nextCursor,
    },
  };
}
