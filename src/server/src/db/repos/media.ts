import type { Db } from "../types.ts";
import { newId, nowIso } from "../ids.ts";
import type { MediaAssetRow, MediaStatus } from "../models.ts";

const STATUSES: readonly MediaStatus[] = ["pending", "ready", "deleted"];

export interface CreateMediaAssetInput {
  owner_id: string;
  kind: string;
  mime_type: string;
  size_bytes: number;
  storage_key: string;
}

export async function createMediaAsset(db: Db, input: CreateMediaAssetInput): Promise<MediaAssetRow> {
  const now = nowIso();
  const row: MediaAssetRow = {
    id: newId(),
    owner_id: input.owner_id,
    kind: input.kind,
    mime_type: input.mime_type,
    size_bytes: input.size_bytes,
    storage_key: input.storage_key,
    status: "pending",
    created_at: now,
    updated_at: now,
  };
  await db.run(
    `INSERT INTO media_assets (id, owner_id, kind, mime_type, size_bytes, storage_key, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [row.id, row.owner_id, row.kind, row.mime_type, row.size_bytes, row.storage_key, row.status, row.created_at, row.updated_at],
  );
  return row;
}

export async function findMediaAssetById(db: Db, id: string): Promise<MediaAssetRow | null> {
  return db.queryOne<MediaAssetRow>("SELECT * FROM media_assets WHERE id = ?", [id]);
}

export async function markMediaAssetStatus(db: Db, id: string, status: MediaStatus): Promise<MediaAssetRow | null> {
  if (!STATUSES.includes(status)) throw new Error(`invalid media status: ${status}`);
  const existing = await findMediaAssetById(db, id);
  if (!existing) return null;
  const updated: MediaAssetRow = { ...existing, status, updated_at: nowIso() };
  await db.run(`UPDATE media_assets SET status = ?, updated_at = ? WHERE id = ?`, [updated.status, updated.updated_at, id]);
  return updated;
}

export async function listPendingMediaOlderThan(db: Db, olderThanIso: string): Promise<MediaAssetRow[]> {
  return db.query<MediaAssetRow>(
    `SELECT * FROM media_assets WHERE status = 'pending' AND created_at < ? ORDER BY created_at ASC`,
    [olderThanIso],
  );
}

export async function deleteMediaAsset(db: Db, id: string): Promise<boolean> {
  const r = await db.run(`DELETE FROM media_assets WHERE id = ?`, [id]);
  return r.changes > 0;
}
