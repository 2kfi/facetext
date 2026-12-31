import { randomBytes } from "node:crypto";
import type { Db } from "../db/types.ts";
import type { ErrorEnvelope, MediaDTO, MediaKind } from "../../../shared/api.ts";
import { authenticateBearer } from "../auth/service.ts";
import { findConversationById, findMember } from "../db/repos/conversations.ts";
import { createMediaAsset, findMediaAssetById, listPendingMediaOlderThan, markMediaAssetStatus } from "../db/repos/media.ts";
import type { MediaAssetRow } from "../db/models.ts";
import type { StorageAdapter } from "../storage/types.ts";
import { mimeAllowedForKind, normalizeMime, sniffMatchesDeclared, sniffMime } from "./sniff.ts";

export type SvcResult<T> = { ok: true; value: T } | { ok: false; status: number; error: ErrorEnvelope };

export const MAX_MEDIA_BYTES: Record<MediaKind, number> = {
  photo: 25 * 1024 * 1024,
  video: 200 * 1024 * 1024,
  voice: 25 * 1024 * 1024,
};

export const DEFAULT_PRESIGN_TTL_SECONDS = 900; // 15 min
export const ABANDONED_PENDING_HOURS = 24;

function err(status: number, code: string, message: string, fieldErrors?: Record<string, string[]>): SvcResult<never> {
  return { ok: false, status, error: fieldErrors ? { code, message, fieldErrors } : { code, message } };
}

function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

function isMediaKind(v: unknown): v is MediaKind {
  return v === "photo" || v === "video" || v === "voice";
}

export function toMediaDTO(row: MediaAssetRow): MediaDTO {
  // kind/status stored as strings in DB; constrain to known values at the edges.
  const kind = (row.kind === "photo" || row.kind === "video" || row.kind === "voice") ? row.kind : "photo";
  const status = (row.status === "pending" || row.status === "ready" || row.status === "deleted") ? row.status : row.status;
  return {
    id: row.id,
    ownerId: row.owner_id,
    kind,
    status,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    originalName: null,
    createdAt: row.created_at,
  };
}

export function makeStorageKey(mediaId: string): string {
  return `m/${mediaId}/${randomBytes(16).toString("hex")}`;
}

function hasRealStorageKey(media: MediaAssetRow): boolean {
  return typeof media.storage_key === "string" && media.storage_key.startsWith("m/") && !media.storage_key.includes("..");
}

export interface CreateIntentInput {
  kind?: unknown;
  mimeType?: unknown;
  sizeBytes?: unknown;
  conversationId?: unknown;
}

export interface CreateIntentResult {
  media: MediaDTO;
  upload: { url: string; method: "PUT"; headers?: Record<string, string>; expiresAt: string };
}

export async function createMediaIntent(
  db: Db,
  storage: StorageAdapter,
  authHeader: string | undefined,
  raw: unknown,
  baseUrl: string,
): Promise<SvcResult<CreateIntentResult>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  const userId = auth.value.user.id;

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return err(400, "invalid_request", "Invalid JSON body.");
  const b = raw as Record<string, unknown>;

  if (!isMediaKind(b.kind)) return err(400, "validation_error", "Invalid media kind.", { kind: ["Must be photo, video, or voice."] });
  const kind = b.kind;

  if (typeof b.mimeType !== "string" || b.mimeType.trim().length === 0 || b.mimeType.length > 255) {
    return err(400, "validation_error", "Invalid MIME type.", { mimeType: ["Must be a non-empty string."] });
  }
  const mimeType = normalizeMime(b.mimeType);
  if (!mimeAllowedForKind(kind, mimeType)) {
    return err(400, "validation_error", "MIME type is not allowed for this kind.", { mimeType: ["MIME type does not match kind."] });
  }

  if (typeof b.sizeBytes !== "number" || !Number.isInteger(b.sizeBytes) || b.sizeBytes <= 0) {
    return err(400, "validation_error", "Invalid sizeBytes.", { sizeBytes: ["Must be a positive integer."] });
  }
  const cap = MAX_MEDIA_BYTES[kind];
  if (b.sizeBytes > cap) {
    return err(400, "validation_error", "File is too large.", { sizeBytes: [`Max ${cap} bytes for ${kind}.`] });
  }
  const sizeBytes = b.sizeBytes;

  if (b.conversationId !== undefined && b.conversationId !== null) {
    if (!isUuid(b.conversationId)) return err(400, "validation_error", "Invalid conversationId.", { conversationId: ["Must be a UUID."] });
    const conv = await findConversationById(db, b.conversationId);
    if (!conv) return err(404, "not_found", "Conversation not found.");
    const member = await findMember(db, b.conversationId, userId);
    if (!member) return err(403, "forbidden", "You are not a member of this conversation.");
  }

  const row = await createMediaAsset(db, {
    owner_id: userId,
    kind,
    mime_type: mimeType,
    size_bytes: sizeBytes,
    storage_key: "__pending__", // placeholder, replaced immediately below
  });
  const storageKey = makeStorageKey(row.id);
  // Update storage key (small direct update; no repo helper needed).
  await db.run(`UPDATE media_assets SET storage_key = ?, updated_at = ? WHERE id = ?`, [storageKey, row.updated_at, row.id]);
  const stored = { ...row, storage_key: storageKey };

  let upload: { url: string; method: "PUT"; headers?: Record<string, string>; expiresAt: string };
  if (storage.kind === "local") {
    // Local upload goes through our authenticated endpoint.
    const expiresAt = new Date(Date.now() + DEFAULT_PRESIGN_TTL_SECONDS * 1000).toISOString();
    upload = {
      url: `${baseUrl}/media/${row.id}/upload`,
      method: "PUT",
      headers: { "content-type": mimeType },
      expiresAt,
    };
  } else {
    const presigned = await storage.presignPut(storageKey, mimeType, sizeBytes);
    upload = { url: presigned.url, method: "PUT", ...(presigned.headers ? { headers: presigned.headers } : {}), expiresAt: presigned.expiresAt };
  }

  return { ok: true, value: { media: toMediaDTO(stored), upload } };
}

async function canAccessMedia(db: Db, media: MediaAssetRow, userId: string): Promise<boolean> {
  if (media.owner_id === userId) return true;
  // Scoped access: any conversation member where this media was attached to a message.
  const rows = await db.query<{ conversation_id: string }>(
    `SELECT DISTINCT conversation_id FROM messages WHERE media_id = ?`,
    [media.id],
  );
  for (const row of rows) {
    const member = await findMember(db, row.conversation_id, userId);
    if (member) return true;
  }
  return false;
}

export async function completeMedia(
  db: Db,
  storage: StorageAdapter,
  authHeader: string | undefined,
  mediaId: string,
): Promise<SvcResult<{ media: MediaDTO }>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(mediaId)) return err(400, "validation_error", "Invalid media id.", { mediaId: ["Must be a UUID."] });

  const media = await findMediaAssetById(db, mediaId);
  if (!media) return err(404, "not_found", "Media not found.");
  if (media.owner_id !== auth.value.user.id) return err(403, "forbidden", "You do not own this media.");
  if (media.status !== "pending") return err(409, "invalid_state", "Media is not pending.");
  if (!hasRealStorageKey(media)) return err(409, "invalid_state", "Media upload was not initialized.");

  const head = await storage.head(media.storage_key);
  if (!head.exists) {
    await markMediaAssetStatus(db, media.id, "deleted");
    return err(400, "upload_missing", "Uploaded object not found.");
  }
  const actualSize = head.sizeBytes;
  if (actualSize === undefined || actualSize <= 0) {
    await markMediaAssetStatus(db, media.id, "deleted");
    await safeDeleteObject(storage, media.storage_key);
    return err(400, "invalid_upload", "Uploaded object size is invalid.");
  }
  const cap = (MAX_MEDIA_BYTES as Record<string, number>)[media.kind] ?? 0;
  if (actualSize > cap || actualSize > media.size_bytes) {
    await markMediaAssetStatus(db, media.id, "deleted");
    await safeDeleteObject(storage, media.storage_key);
    return err(400, "invalid_upload", "Uploaded object size does not match intent.");
  }

  const prefix = storage.readPrefix ? await storage.readPrefix(media.storage_key, 64) : null;
  if (!prefix || prefix.length < 3) {
    await markMediaAssetStatus(db, media.id, "deleted");
    await safeDeleteObject(storage, media.storage_key);
    return err(400, "invalid_upload", "Uploaded object could not be verified.");
  }

  const sniffed = sniffMime(prefix);
  if (!sniffMatchesDeclared(media.kind, media.mime_type, sniffed)) {
    await markMediaAssetStatus(db, media.id, "deleted");
    await safeDeleteObject(storage, media.storage_key);
    return err(400, "mime_mismatch", "Uploaded content type does not match declared media type.");
  }

  // Persist actual verified size (may be smaller than declared cap, never larger than intent).
  await db.run(`UPDATE media_assets SET size_bytes = ?, updated_at = ? WHERE id = ?`, [actualSize, new Date().toISOString(), media.id]);
  const ready = await markMediaAssetStatus(db, media.id, "ready");
  if (!ready) return err(404, "not_found", "Media not found.");
  return { ok: true, value: { media: toMediaDTO({ ...ready, size_bytes: actualSize }) } };
}

export type DownloadResult =
  | { kind: "redirect"; url: string }
  | { kind: "local"; storageKey: string; mimeType: string; sizeBytes: number; filename: string };

export async function downloadMedia(
  db: Db,
  storage: StorageAdapter,
  authHeader: string | undefined,
  mediaId: string,
): Promise<SvcResult<DownloadResult>> {
  if (!isUuid(mediaId)) return err(400, "validation_error", "Invalid media id.", { mediaId: ["Must be a UUID."] });

  const media = await findMediaAssetById(db, mediaId);
  if (!media) return err(404, "not_found", "Media not found.");
  if (media.status !== "ready") return err(404, "not_found", "Media not found.");
  if (!hasRealStorageKey(media)) return err(404, "not_found", "Media not found.");

  const auth = await authenticateBearer(db, authHeader);
  if (auth.ok) {
    const allowed = await canAccessMedia(db, media, auth.value.user.id);
    if (!allowed) return err(403, "forbidden", "You do not have access to this media.");
  } else {
    // Avatars must be renderable via <img src>; allow public read only for media referenced as a user avatar.
    const avatarRef = await db.query<{ id: string }>(`SELECT id FROM users WHERE avatar_media_id = ? LIMIT 1`, [media.id]);
    if (avatarRef.length === 0) return auth;
  }

  if (storage.kind === "local") {
    const head = await storage.head(media.storage_key);
    if (!head.exists) return err(404, "not_found", "Media not found.");
    return { ok: true, value: { kind: "local", storageKey: media.storage_key, mimeType: media.mime_type, sizeBytes: head.sizeBytes ?? media.size_bytes, filename: `${media.id}` } };
  }

  const presigned = await storage.presignGet(media.storage_key);
  return { ok: true, value: { kind: "redirect", url: presigned.url } };
}

export async function deleteMedia(
  db: Db,
  storage: StorageAdapter,
  authHeader: string | undefined,
  mediaId: string,
): Promise<SvcResult<{ deleted: true }>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(mediaId)) return err(400, "validation_error", "Invalid media id.", { mediaId: ["Must be a UUID."] });

  const media = await findMediaAssetById(db, mediaId);
  if (!media) return err(404, "not_found", "Media not found.");
  if (media.owner_id !== auth.value.user.id) return err(403, "forbidden", "You do not own this media.");

  await safeDeleteObject(storage, media.storage_key);
  await markMediaAssetStatus(db, media.id, "deleted");
  return { ok: true, value: { deleted: true } };
}

async function safeDeleteObject(storage: StorageAdapter, storageKey: string): Promise<void> {
  try {
    await storage.delete(storageKey);
  } catch {
    // best-effort; sweep/retry can handle orphaned objects
  }
}

export interface SweepResult {
  scanned: number;
  deleted: number;
}

export async function runMediaSweep(db: Db, storage: StorageAdapter, olderThanHours = ABANDONED_PENDING_HOURS): Promise<SweepResult> {
  const cutoff = new Date(Date.now() - olderThanHours * 60 * 60 * 1000).toISOString();
  const rows = await listPendingMediaOlderThan(db, cutoff);
  let deleted = 0;
  for (const row of rows) {
    await safeDeleteObject(storage, row.storage_key);
    const ok = await markMediaAssetStatus(db, row.id, "deleted");
    // Also remove row to avoid unbounded growth; status deleted is enough but row delete is cleaner for sweep.
    await db.run(`DELETE FROM media_assets WHERE id = ? AND status = 'deleted'`, [row.id]);
    if (ok) deleted += 1;
  }
  return { scanned: rows.length, deleted };
}

/** Starts a periodic sweep. Returns a stop function. */
export function startMediaSweepInterval(db: Db, storage: StorageAdapter, intervalMs = 60 * 60 * 1000): () => void {
  const timer = setInterval(() => {
    void runMediaSweep(db, storage).catch(() => {
      // never throw from timer; no logging of secrets/URLs
    });
  }, intervalMs);
  // don't keep process alive just for sweep
  (timer as unknown as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
