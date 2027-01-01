import type { IncomingMessage, ServerResponse } from "node:http";
import { Buffer } from "node:buffer";
import type { Db } from "../db/types.ts";
import type { StorageAdapter } from "../storage/types.ts";
import { authenticateBearer } from "../auth/service.ts";
import { methodNotAllowed, readJsonBodyOrError, sendError, sendJson } from "../auth/http.ts";
import { findMediaAssetById, markMediaAssetStatus } from "../db/repos/media.ts";
import { completeMedia, createMediaIntent, deleteMedia, downloadMedia, MAX_MEDIA_BYTES } from "../media/service.ts";

export interface MediaRouteDeps {
  db: Db;
  storage: StorageAdapter;
  /** Public base URL (e.g. https://api.example.com). Used for local upload URL. */
  publicBaseUrl?: string | undefined;
}

export function registerMediaRoutes(deps: MediaRouteDeps) {
  return (req: IncomingMessage, res: ServerResponse, url: URL) => handleMedia(req, res, url, deps);
}

export async function handleMedia(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: MediaRouteDeps,
): Promise<boolean> {
  const p = url.pathname;

  if (p === "/media/intents") {
    if (req.method !== "POST") return methodNotAllowed(res, ["POST"]), true;
    const body = await readJsonBodyOrError(req, res);
    if (body === undefined) return true;
    const baseUrl = deps.publicBaseUrl ?? inferBaseUrl(req);
    const result = await createMediaIntent(deps.db, deps.storage, req.headers.authorization, body, baseUrl);
    if (!result.ok) return sendError(res, result.status, result.error), true;
    sendJson(res, 201, result.value);
    return true;
  }

  const m = p.match(/^\/media\/([^/]+)(?:\/(upload|complete|download))?$/);
  if (!m) return false;
  const mediaId = decodeURIComponent(m[1] ?? "");
  const action = m[2] ?? "";

  if (action === "complete") {
    if (req.method !== "POST") return methodNotAllowed(res, ["POST"]), true;
    const result = await completeMedia(deps.db, deps.storage, req.headers.authorization, mediaId);
    if (!result.ok) return sendError(res, result.status, result.error), true;
    sendJson(res, 200, result.value);
    return true;
  }

  if (action === "upload") {
    if (req.method !== "PUT") return methodNotAllowed(res, ["PUT"]), true;
    await handleLocalUpload(req, res, deps, mediaId);
    return true;
  }

  if (action === "download") {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]), true;
    const result = await downloadMedia(deps.db, deps.storage, req.headers.authorization, mediaId);
    if (!result.ok) return sendError(res, result.status, result.error), true;
    if (result.value.kind === "redirect") {
      res.statusCode = 302;
      res.setHeader("location", result.value.url);
      res.setHeader("cache-control", "no-store");
      // Do not expose signed URL in body/logs.
      res.end();
      return true;
    }
    const { storageKey, mimeType, sizeBytes, filename } = result.value;
    if (deps.storage.openReadStream) {
      const stream = await deps.storage.openReadStream(storageKey);
      if (!stream) { sendError(res, 404, { code: "not_found", message: "Media not found." }); return true; }
      res.statusCode = 200;
      res.setHeader("content-type", mimeType);
      res.setHeader("content-length", String(sizeBytes));
      res.setHeader("content-disposition", `attachment; filename="${safeFilename(filename)}"`);
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("cache-control", "private, no-store");
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => { if (!stream.destroyed) stream.destroy(); };
        stream.on("error", (e) => { cleanup(); reject(e); });
        res.on("error", (e) => { cleanup(); reject(e); });
        res.on("close", () => { cleanup(); resolve(); });
        res.on("finish", () => { cleanup(); resolve(); });
        stream.pipe(res);
      }).catch(() => {
        if (!res.writableEnded) res.destroy();
      });
      return true;
    }
    if (!deps.storage.readLocal) {
      sendError(res, 500, { code: "internal_error", message: "Local storage is misconfigured." });
      return true;
    }
    const file = await deps.storage.readLocal(storageKey);
    if (!file) { sendError(res, 404, { code: "not_found", message: "Media not found." }); return true; }
    res.statusCode = 200;
    res.setHeader("content-type", mimeType);
    res.setHeader("content-length", String(file.sizeBytes));
    res.setHeader("content-disposition", `attachment; filename="${safeFilename(filename)}"`);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cache-control", "private, no-store");
    res.end(Buffer.from(file.body));
    return true;
  }

  if (action === "") {
    if (req.method !== "DELETE") return methodNotAllowed(res, ["DELETE"]), true;
    const result = await deleteMedia(deps.db, deps.storage, req.headers.authorization, mediaId);
    if (!result.ok) return sendError(res, result.status, result.error), true;
    res.statusCode = 204;
    res.setHeader("cache-control", "no-store");
    res.end();
    return true;
  }

  sendError(res, 404, { code: "not_found", message: "Not found." });
  return true;
}

async function handleLocalUpload(req: IncomingMessage, res: ServerResponse, deps: MediaRouteDeps, mediaId: string): Promise<void> {
  const auth = await authenticateBearer(deps.db, req.headers.authorization);
  if (!auth.ok) return sendError(res, auth.status, auth.error);

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(mediaId)) {
    return sendError(res, 400, { code: "validation_error", message: "Invalid media id." });
  }

  const media = await findMediaAssetById(deps.db, mediaId);
  if (!media) return sendError(res, 404, { code: "not_found", message: "Media not found." });
  if (media.owner_id !== auth.value.user.id) return sendError(res, 403, { code: "forbidden", message: "You do not own this media." });
  if (media.status !== "pending") return sendError(res, 409, { code: "invalid_state", message: "Media is not pending." });
  if (!media.storage_key.startsWith("m/") || media.storage_key.includes("..")) return sendError(res, 409, { code: "invalid_state", message: "Media upload was not initialized." });

  const cap = (MAX_MEDIA_BYTES as Record<string, number>)[media.kind] ?? 0;
  const max = Math.min(media.size_bytes, cap);
  if (max <= 0) return sendError(res, 400, { code: "invalid_upload", message: "Invalid upload size." });

  let sizeBytes = 0;
  try {
    if (deps.storage.putStream) {
      sizeBytes = await deps.storage.putStream(media.storage_key, req, media.mime_type, max);
    } else {
      const body = await readRawBody(req, max);
      if (!body.ok) return sendError(res, body.status, body.error);
      sizeBytes = body.value.byteLength;
      if (sizeBytes > 0) await deps.storage.put(media.storage_key, body.value, media.mime_type);
    }
  } catch (e) {
    if ((e as { code?: string })?.code === "BODY_TOO_LARGE") {
      await markMediaAssetStatus(deps.db, media.id, "deleted");
      return sendError(res, 413, { code: "body_too_large", message: "Upload exceeds allowed size." });
    }
    return sendError(res, 500, { code: "storage_error", message: "Failed to store upload." });
  }

  if (sizeBytes <= 0) {
    await safeDeleteObject(deps.storage, media.storage_key);
    return sendError(res, 400, { code: "invalid_upload", message: "Empty upload." });
  }
  if (sizeBytes > media.size_bytes) {
    await markMediaAssetStatus(deps.db, media.id, "deleted");
    await safeDeleteObject(deps.storage, media.storage_key);
    return sendError(res, 400, { code: "invalid_upload", message: "Uploaded object exceeds declared size." });
  }

  res.statusCode = 204;
  res.setHeader("cache-control", "no-store");
  res.end();
}

async function readRawBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; value: Uint8Array } | { ok: false; status: number; error: { code: string; message: string } }> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      return { ok: false, status: 413, error: { code: "body_too_large", message: "Upload exceeds allowed size." } };
    }
    chunks.push(buf);
  }
  return { ok: true, value: new Uint8Array(Buffer.concat(chunks)) };
}

async function safeDeleteObject(storage: StorageAdapter, storageKey: string): Promise<void> {
  try {
    await storage.delete(storageKey);
  } catch {
    // best-effort
  }
}

function inferBaseUrl(req: IncomingMessage): string {
  const rawProto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim().toLowerCase() || "http";
  const proto = rawProto === "https" || rawProto === "http" ? rawProto : "http";
  const rawHost = (req.headers.host ?? "localhost").trim();
  const host = /^(?:[A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])(?::\d{1,5})?$/.test(rawHost) && !rawHost.includes("..") ? rawHost : "localhost";
  return `${proto}://${host}`;
}

function safeFilename(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "download";
}
