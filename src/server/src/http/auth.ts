import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "../db/types.ts";
import { getClientIp, methodNotAllowed, readJsonBodyOrError, sendError, sendJson } from "../auth/http.ts";
import { authIpLimiter, authUserLimiter } from "../auth/rate-limit.ts";
import { authenticateBearer, login, logout, signup, validateLogin, validateSignup } from "../auth/service.ts";

export async function handleAuthSignup(req: IncomingMessage, res: ServerResponse, db: Db): Promise<void> {
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  if (!checkRateLimit(req, res)) return;

  const body = await readJsonBodyOrError(req, res);
  if (body === undefined) return;
  const parsed = validateSignup(body);
  if (!parsed.ok) return sendError(res, parsed.status, parsed.error);

  const ip = getClientIp(req);
  const userLimit = authUserLimiter.check(`signup:user:${parsed.value.username.toLowerCase()}`);
  if (!userLimit.ok) return sendRateLimited(res, userLimit.retryAfterSeconds);

  const result = await signup(db, parsed.value);
  if (!result.ok) return sendError(res, result.status, result.error);
  sendJson(res, 201, result.value);
}

export async function handleAuthLogin(req: IncomingMessage, res: ServerResponse, db: Db): Promise<void> {
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  if (!checkRateLimit(req, res)) return;

  const body = await readJsonBodyOrError(req, res);
  if (body === undefined) return;
  const parsed = validateLogin(body);
  if (!parsed.ok) return sendError(res, parsed.status, parsed.error);

  const userLimit = authUserLimiter.check(`login:user:${parsed.value.username.toLowerCase()}`);
  if (!userLimit.ok) return sendRateLimited(res, userLimit.retryAfterSeconds);

  const result = await login(db, parsed.value);
  if (!result.ok) return sendError(res, result.status, result.error);
  sendJson(res, 200, result.value);
}

export async function handleAuthLogout(req: IncomingMessage, res: ServerResponse, db: Db): Promise<void> {
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  if (!checkRateLimit(req, res)) return;

  const auth = await authenticateBearer(db, req.headers.authorization);
  if (!auth.ok) return sendError(res, auth.status, auth.error);
  await logout(db, auth.value.sessionId);
  res.statusCode = 204;
  res.setHeader("cache-control", "no-store");
  res.end();
}

function checkRateLimit(req: IncomingMessage, res: ServerResponse): boolean {
  const ip = getClientIp(req);
  const r = authIpLimiter.check(`auth:ip:${ip}`);
  if (!r.ok) {
    sendRateLimited(res, r.retryAfterSeconds);
    return false;
  }
  return true;
}

function sendRateLimited(res: ServerResponse, retryAfterSeconds: number): void {
  res.setHeader("retry-after", String(retryAfterSeconds));
  sendError(res, 429, { code: "rate_limited", message: "Too many requests. Try again later." });
}
