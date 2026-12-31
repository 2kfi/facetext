import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "../db/types.ts";
import { methodNotAllowed, readJsonBodyOrError, sendError, sendJson } from "../auth/http.ts";
import { createNote, deleteNote, getMyActiveNote, getUserActiveNote } from "../conversations/service.ts";

type Deps = { db: Db };

export function registerNoteRoutes(deps: Deps) {
  return (req: IncomingMessage, res: ServerResponse, url: URL) => handleNotes(req, res, deps.db, url);
}

export async function handleNotes(
  req: IncomingMessage,
  res: ServerResponse,
  db: Db,
  url: URL,
): Promise<boolean> {
  const p = url.pathname;

  if (p === "/notes") {
    if (req.method !== "POST") return methodNotAllowed(res, ["POST"]), true;
    const body = await readJsonBodyOrError(req, res);
    if (body === undefined) return true;
    const result = await createNote(db, req.headers.authorization, body);
    if (!result.ok) return void sendError(res, result.status, result.error), true;
    sendJson(res, 201, result.value);
    return true;
  }

  if (p === "/notes/me") {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]), true;
    const result = await getMyActiveNote(db, req.headers.authorization);
    if (!result.ok) return void sendError(res, result.status, result.error), true;
    sendJson(res, 200, result.value);
    return true;
  }

  const userNote = p.match(/^\/notes\/user\/([^/]+)$/);
  if (userNote) {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]), true;
    const userId = decodeURIComponent(userNote[1] ?? "");
    const result = await getUserActiveNote(db, req.headers.authorization, userId);
    if (!result.ok) return void sendError(res, result.status, result.error), true;
    sendJson(res, 200, result.value);
    return true;
  }

  // Convenience alias: GET /users/:id/note
  const alias = p.match(/^\/users\/([^/]+)\/note$/);
  if (alias) {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]), true;
    const userId = decodeURIComponent(alias[1] ?? "");
    const result = await getUserActiveNote(db, req.headers.authorization, userId);
    if (!result.ok) return void sendError(res, result.status, result.error), true;
    sendJson(res, 200, result.value);
    return true;
  }

  const del = p.match(/^\/notes\/([^/]+)$/);
  if (del) {
    if (req.method !== "DELETE") return methodNotAllowed(res, ["DELETE"]), true;
    const noteId = decodeURIComponent(del[1] ?? "");
    // Do not treat "me" or "user" as ids here; they were handled above.
    if (noteId === "me" || noteId === "user") return false;
    const result = await deleteNote(db, req.headers.authorization, noteId);
    if (!result.ok) return void sendError(res, result.status, result.error), true;
    res.statusCode = 204;
    res.setHeader("cache-control", "no-store");
    res.end();
    return true;
  }

  return false;
}
