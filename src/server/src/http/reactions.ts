import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "../db/types.ts";
import { methodNotAllowed, readJsonBodyOrError, sendError, sendJson } from "../auth/http.ts";
import {
  clearReaction,
  listReactionsForConversation,
  listReactionsForMessage,
  setReaction,
} from "../reactions/service.ts";

export interface ReactionsRouteOptions {
  onReactionUpdated?: (event: {
    conversationId: string;
    messageId: string;
    userId: string;
    emoji: string | null;
    createdAt: string;
  }) => void | Promise<void>;
}

/**
 * Mount in index.ts (Chief):
 *
 *   const msgReact = /^\/messages\/([^/]+)\/reactions$/.exec(p);
 *   if (msgReact) return await handleMessageReactions(req, res, db, decodeURIComponent(msgReact[1]!));
 *   const convReact = /^\/conversations\/([^/]+)\/reactions$/.exec(p);
 *   if (convReact) return await handleConversationReactions(req, res, db, decodeURIComponent(convReact[1]!));
 *
 * Endpoints:
 *   POST   /messages/:id/reactions    body { emoji }  -> { reaction } (upsert my reaction)
 *   DELETE /messages/:id/reactions                    -> 204 (removes my reaction)
 *   GET    /messages/:id/reactions                    -> { items: ReactionDTO[] }
 *   GET    /conversations/:id/reactions               -> { items: ReactionDTO[] } (all reactions in convo)
 */
export async function handleMessageReactions(
  req: IncomingMessage,
  res: ServerResponse,
  db: Db,
  messageId: string,
  opts: ReactionsRouteOptions = {},
): Promise<void> {
  if (req.method === "POST") {
    const body = await readJsonBodyOrError(req, res);
    if (body === undefined) return;
    const result = await setReaction(db, req.headers.authorization, messageId, body);
    if (!result.ok) return sendError(res, result.status, result.error);
    if (opts.onReactionUpdated) {
      await opts.onReactionUpdated({
        conversationId: result.value.conversationId,
        messageId: result.value.reaction.messageId,
        userId: result.value.reaction.userId,
        emoji: result.value.reaction.emoji,
        createdAt: result.value.reaction.createdAt,
      });
    }
    return sendJson(res, 200, { reaction: result.value.reaction });
  }
  if (req.method === "DELETE") {
    const result = await clearReaction(db, req.headers.authorization, messageId);
    if (!result.ok) return sendError(res, result.status, result.error);
    if (opts.onReactionUpdated) {
      await opts.onReactionUpdated({
        conversationId: result.value.conversationId,
        messageId: result.value.messageId,
        userId: result.value.userId,
        emoji: null,
        createdAt: new Date().toISOString(),
      });
    }
    res.statusCode = 204;
    res.setHeader("cache-control", "no-store");
    res.end();
    return;
  }
  if (req.method === "GET") {
    const result = await listReactionsForMessage(db, req.headers.authorization, messageId);
    if (!result.ok) return sendError(res, result.status, result.error);
    return sendJson(res, 200, result.value);
  }
  return methodNotAllowed(res, ["GET", "POST", "DELETE"]);
}

export async function handleConversationReactions(
  req: IncomingMessage,
  res: ServerResponse,
  db: Db,
  conversationId: string,
): Promise<void> {
  if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
  const result = await listReactionsForConversation(db, req.headers.authorization, conversationId);
  if (!result.ok) return sendError(res, result.status, result.error);
  return sendJson(res, 200, result.value);
}
