import type { IncomingMessage, ServerResponse } from "node:http";
import type { ErrorEnvelope } from "../../../shared/api.ts";

const MAX_BODY_BYTES = 64 * 1024;

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("cache-control", "no-store");
  res.end(json);
}

export function sendError(res: ServerResponse, status: number, error: ErrorEnvelope): void {
  sendJson(res, status, { error });
}

export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new BodyTooLargeError();
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new InvalidJsonError();
  }
}

export class BodyTooLargeError extends Error {
  constructor() { super("Body too large"); this.name = "BodyTooLargeError"; }
}
export class InvalidJsonError extends Error {
  constructor() { super("Invalid JSON"); this.name = "InvalidJsonError"; }
}

export function getClientIp(req: IncomingMessage): string {
  // Minimal: trust socket address only (no X-Forwarded-For parsing to avoid spoofable rate-limit bypass).
  return req.socket.remoteAddress || "unknown";
}

export function methodNotAllowed(res: ServerResponse, allowed: string[]): void {
  res.setHeader("allow", allowed.join(", "));
  sendError(res, 405, { code: "method_not_allowed", message: "Method not allowed." });
}

export async function readJsonBodyOrError(req: IncomingMessage, res: ServerResponse): Promise<unknown | undefined> {
  try {
    return await readJsonBody(req);
  } catch (e) {
    if (e instanceof BodyTooLargeError) {
      sendError(res, 413, { code: "body_too_large", message: "Request body is too large." });
      return undefined;
    }
    if (e instanceof InvalidJsonError) {
      sendError(res, 400, { code: "invalid_json", message: "Invalid JSON body." });
      return undefined;
    }
    throw e;
  }
}

