import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "../db/types.ts";
import { methodNotAllowed, sendError, sendJson } from "../auth/http.ts";
import { authenticateBearer } from "../auth/service.ts";
import { getUserById, searchUsersByUsernamePrefix } from "../users/service.ts";

type Deps = { db: Db };

export function registerUserRoutes(deps: Deps) {
  return (req: IncomingMessage, res: ServerResponse, url: URL) => handleUsers(req, res, deps.db, url);
}

/**
 * GET /users/:id          -> { user: UserDTO }
 * GET /users/search?username=<prefix> -> { items: UserDTO[] } (max 10)
 *
 * Returns false for anything else under /users/, notably
 * /users/:id/note, which the notes handler owns (Ticket 6 alias).
 * Auth is required on both routes (authed-only lookup).
 */
export async function handleUsers(
  req: IncomingMessage,
  res: ServerResponse,
  db: Db,
  url: URL,
): Promise<boolean> {
  const p = url.pathname;

  const search = p === "/users/search";
  const byId = p.match(/^\/users\/([^/]+)$/);
  // /users/:id/note (and any deeper path) is not ours: leave it to notes.
  if (!search && !byId) return false;

  if (req.method !== "GET") {
    methodNotAllowed(res, ["GET"]);
    return true;
  }

  const auth = await authenticateBearer(db, req.headers.authorization);
  if (!auth.ok) {
    sendError(res, auth.status, auth.error);
    return true;
  }

  if (search) {
    const q = url.searchParams.get("username") ?? "";
    const items = await searchUsersByUsernamePrefix(db, q);
    sendJson(res, 200, { items });
    return true;
  }

  const id = decodeURIComponent(byId![1] ?? "");
  const user = await getUserById(db, id);
  if (!user) {
    sendError(res, 404, { code: "not_found", message: "User not found." });
    return true;
  }
  sendJson(res, 200, { user });
  return true;
}
