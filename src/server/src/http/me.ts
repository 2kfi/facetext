import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "../db/types.ts";
import { methodNotAllowed, readJsonBodyOrError, sendError, sendJson } from "../auth/http.ts";
import { authenticateBearer, getMe, patchMe, validateUpdateMe } from "../auth/service.ts";

export async function handleMe(req: IncomingMessage, res: ServerResponse, db: Db): Promise<void> {
  if (req.method !== "GET" && req.method !== "PATCH") {
    return methodNotAllowed(res, ["GET", "PATCH"]);
  }

  const auth = await authenticateBearer(db, req.headers.authorization);
  if (!auth.ok) return sendError(res, auth.status, auth.error);

  if (req.method === "GET") {
    const result = await getMe(db, auth.value.user.id);
    if (!result.ok) return sendError(res, result.status, result.error);
    return sendJson(res, 200, result.value);
  }

  const body = await readJsonBodyOrError(req, res);
  if (body === undefined) return;
  const parsed = validateUpdateMe(body);
  if (!parsed.ok) return sendError(res, parsed.status, parsed.error);

  const result = await patchMe(db, auth.value.user.id, parsed.value);
  if (!result.ok) return sendError(res, result.status, result.error);
  return sendJson(res, 200, result.value);
}
