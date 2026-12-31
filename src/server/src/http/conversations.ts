import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "../db/types.ts";
import { methodNotAllowed, readJsonBodyOrError, sendError, sendJson } from "../auth/http.ts";
import {
  addConversationMember,
  createConversation,
  getConversation,
  listConversationMembers,
  listMyConversations,
  markConversationRead,
  patchMyMembership,
  removeConversationMember,
} from "../conversations/service.ts";

type Deps = { db: Db };

export function registerConversationRoutes(deps: Deps) {
  return (req: IncomingMessage, res: ServerResponse, url: URL) => handleConversations(req, res, deps.db, url);
}

export async function handleConversations(
  req: IncomingMessage,
  res: ServerResponse,
  db: Db,
  url: URL,
): Promise<boolean> {
  const p = url.pathname;

  if (p === "/conversations") {
    if (req.method === "POST") {
      const body = await readJsonBodyOrError(req, res);
      if (body === undefined) return true;
      const result = await createConversation(db, req.headers.authorization, body);
      if (!result.ok) return void sendError(res, result.status, result.error), true;
      sendJson(res, 201, result.value);
      return true;
    }
    if (req.method === "GET") {
      const result = await listMyConversations(db, req.headers.authorization);
      if (!result.ok) return void sendError(res, result.status, result.error), true;
      sendJson(res, 200, result.value);
      return true;
    }
    methodNotAllowed(res, ["GET", "POST"]);
    return true;
  }

  const m = p.match(/^\/conversations\/([^/]+)(?:\/(.*))?$/);
  if (!m) return false;
  const conversationId = decodeURIComponent(m[1] ?? "");
  const rest = m[2] ?? "";

  if (rest === "") {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]), true;
    const result = await getConversation(db, req.headers.authorization, conversationId);
    if (!result.ok) return void sendError(res, result.status, result.error), true;
    sendJson(res, 200, result.value);
    return true;
  }

  if (rest === "members") {
    if (req.method === "GET") {
      const result = await listConversationMembers(db, req.headers.authorization, conversationId);
      if (!result.ok) return void sendError(res, result.status, result.error), true;
      sendJson(res, 200, result.value);
      return true;
    }
    if (req.method === "POST") {
      const body = await readJsonBodyOrError(req, res);
      if (body === undefined) return true;
      const result = await addConversationMember(db, req.headers.authorization, conversationId, body);
      if (!result.ok) return void sendError(res, result.status, result.error), true;
      sendJson(res, 201, result.value);
      return true;
    }
    methodNotAllowed(res, ["GET", "POST"]);
    return true;
  }

  if (rest === "members/me") {
    if (req.method !== "PATCH") return methodNotAllowed(res, ["PATCH"]), true;
    const body = await readJsonBodyOrError(req, res);
    if (body === undefined) return true;
    const result = await patchMyMembership(db, req.headers.authorization, conversationId, body);
    if (!result.ok) return void sendError(res, result.status, result.error), true;
    sendJson(res, 200, result.value);
    return true;
  }

  if (rest === "read") {
    if (req.method !== "POST") return methodNotAllowed(res, ["POST"]), true;
    const body = await readJsonBodyOrError(req, res);
    if (body === undefined) return true;
    const result = await markConversationRead(db, req.headers.authorization, conversationId, body);
    if (!result.ok) return void sendError(res, result.status, result.error), true;
    sendJson(res, 200, result.value);
    return true;
  }

  const memberMatch = rest.match(/^members\/([^/]+)$/);
  if (memberMatch) {
    if (req.method !== "DELETE") return methodNotAllowed(res, ["DELETE"]), true;
    const targetUserId = decodeURIComponent(memberMatch[1] ?? "");
    const result = await removeConversationMember(db, req.headers.authorization, conversationId, targetUserId);
    if (!result.ok) return void sendError(res, result.status, result.error), true;
    res.statusCode = 204;
    res.setHeader("cache-control", "no-store");
    res.end();
    return true;
  }

  sendError(res, 404, { code: "not_found", message: "Not found." });
  return true;
}
