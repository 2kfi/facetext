import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "../db/types.ts";
import { methodNotAllowed, readJsonBodyOrError, sendError, sendJson } from "../auth/http.ts";
import { getConversationMessages, sendMessage } from "../messages/service.ts";
import type { SendMessageResult } from "../messages/service.ts";

export interface MessagesRouteOptions {
  // Optional hook for WS broadcast (Ticket 8/Chief wiring). Not used here.
  onMessageCreated?: (result: SendMessageResult) => void | Promise<void>;
}

/**
 * POST /messages  -> send message (message:send, idempotent by clientMessageId)
 * GET  /messages?conversationId=<uuid>&cursor=<messageId>&limit=<n> -> cursor-paginated history
 *
 * Mount in index.ts (Chief):
 *   if (p === "/messages") return await handleMessages(req, res, db);
 */
export async function handleMessages(
  req: IncomingMessage,
  res: ServerResponse,
  db: Db,
  opts: MessagesRouteOptions = {},
): Promise<void> {
  if (req.method === "POST") return handlePostMessage(req, res, db, opts);
  if (req.method === "GET") return handleGetMessages(req, res, db);
  return methodNotAllowed(res, ["GET", "POST"]);
}

/**
 * Optional mount for GET /conversations/:id/messages (Chief may prefer this shape).
 * POST is not supported here; use handleMessages for sends.
 */
export async function handleConversationMessages(
  req: IncomingMessage,
  res: ServerResponse,
  db: Db,
  conversationId: string,
): Promise<void> {
  if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const result = await getConversationMessages(db, req.headers.authorization, {
    conversationId,
    cursor: url.searchParams.get("cursor") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!result.ok) return sendError(res, result.status, result.error);
  return sendJson(res, 200, result.value);
}

async function handlePostMessage(
  req: IncomingMessage,
  res: ServerResponse,
  db: Db,
  opts: MessagesRouteOptions,
): Promise<void> {
  const body = await readJsonBodyOrError(req, res);
  if (body === undefined) return;

  const result = await sendMessage(db, req.headers.authorization, body);
  if (!result.ok) return sendError(res, result.status, result.error);

  if (result.value.created && opts.onMessageCreated) {
    await opts.onMessageCreated(result.value);
  }

  // 201 for newly created, 200 for idempotent replay (original message returned).
  return sendJson(res, result.value.created ? 201 : 200, result.value.message);
}

async function handleGetMessages(req: IncomingMessage, res: ServerResponse, db: Db): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const result = await getConversationMessages(db, req.headers.authorization, {
    conversationId: url.searchParams.get("conversationId") ?? undefined,
    cursor: url.searchParams.get("cursor") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!result.ok) return sendError(res, result.status, result.error);
  return sendJson(res, 200, result.value);
}
