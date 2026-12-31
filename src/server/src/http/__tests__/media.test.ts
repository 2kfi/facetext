import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";

import { openSqlite } from "../../db/adapters/sqlite.ts";
import { migrate } from "../../db/migrate.ts";
import { createUser } from "../../db/repos/users.ts";
import { createConversation } from "../../db/repos/conversations.ts";
import { createSession } from "../../db/repos/sessions.ts";
import { generateToken, hashToken, sessionExpiry } from "../../auth/token.ts";
import { sendError } from "../../auth/http.ts";
import { handleMessages } from "../messages.ts";
import { handleMedia } from "../media.ts";
import { LocalStorageAdapter } from "../../storage/local.ts";
import { runMediaSweep } from "../../media/service.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../../../migrations");

type Db = ReturnType<typeof openSqlite>;

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137]);
const JPEG = new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 255, 217]);

async function seedUser(db: Db, username: string) {
  const user = await createUser(db, { username, password_hash: "hash-not-used" });
  const token = generateToken();
  await createSession(db, { user_id: user.id, token_hash: hashToken(token), expires_at: sessionExpiry() });
  return { user, token };
}

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-media-http-"));
  const db = openSqlite(path.join(tmp, "test.sqlite"));
  await migrate(db, migrationsDir);
  const storage = new LocalStorageAdapter({ dir: path.join(tmp, "blobs") });

  const alice = await seedUser(db, "alice");
  const bob = await seedUser(db, "bob");
  const eve = await seedUser(db, "eve");
  const convo = await createConversation(db, { kind: "dm", created_by: alice.user.id, memberIds: [alice.user.id, bob.user.id] });

  let base = "http://127.0.0.1";
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const p = url.pathname;
      if (p.startsWith("/media")) {
        const handled = await handleMedia(req, res, url, { db, storage, publicBaseUrl: base });
        if (handled) return;
      }
      if (p === "/messages") return await handleMessages(req, res, db);
      sendError(res, 404, { code: "not_found", message: "Not found." });
    } catch {
      if (!res.headersSent) sendError(res, 500, { code: "internal_error", message: "Internal server error." });
      else res.end();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no addr");
  base = `http://127.0.0.1:${addr.port}`;

  return {
    base, db, storage, alice, bob, eve, convo, tmp,
    async close() {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      await db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

async function req(base: string, method: string, p: string, opts?: { token?: string; json?: unknown; body?: Uint8Array; contentType?: string }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers["authorization"] = `Bearer ${opts.token}`;
  let reqBody: BodyInit | undefined;
  if (opts?.json !== undefined) {
    headers["content-type"] = "application/json";
    reqBody = JSON.stringify(opts.json);
  } else if (opts?.body) {
    headers["content-type"] = opts.contentType ?? "application/octet-stream";
    reqBody = Buffer.from(opts.body);
  }
  const init: RequestInit = { method, headers, redirect: "manual" };
  if (reqBody !== undefined) init.body = reqBody;
  const res = await fetch(`${base}${p}`, init);
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, headers: res.headers, text };
}

async function reqBytes(base: string, method: string, p: string, opts?: { token?: string }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers["authorization"] = `Bearer ${opts.token}`;
  const res = await fetch(`${base}${p}`, { method, headers, redirect: "manual" });
  const ab = await res.arrayBuffer();
  return { status: res.status, headers: res.headers, body: new Uint8Array(ab) };
}

test("media flow: intent -> upload -> complete -> ready -> download owner+member; non-member/stranger 403; delete owner-only", async () => {
  const s = await startServer();
  try {
    const intent = await req(s.base, "POST", "/media/intents", {
      token: s.alice.token,
      json: { kind: "photo", mimeType: "image/png", sizeBytes: PNG.length, conversationId: s.convo.id },
    });
    assert.equal(intent.status, 201);
    assert.equal(intent.json.media.ownerId, s.alice.user.id);
    assert.equal(intent.json.media.kind, "photo");
    assert.equal(intent.json.media.status, "pending");
    assert.equal(intent.json.upload.method, "PUT");
    assert.ok(String(intent.json.upload.url).includes(`/media/${intent.json.media.id}/upload`));

    const upload = await req(s.base, "PUT", `/media/${intent.json.media.id}/upload`, { token: s.alice.token, body: PNG, contentType: "image/png" });
    assert.equal(upload.status, 204);

    const complete = await req(s.base, "POST", `/media/${intent.json.media.id}/complete`, { token: s.alice.token });
    assert.equal(complete.status, 200);
    assert.equal(complete.json.media.status, "ready");

    // attach to message in convo so member can download (scoped access via message linkage)
    const msg = await req(s.base, "POST", "/messages", {
      token: s.alice.token,
      json: { conversationId: s.convo.id, clientMessageId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", mediaId: intent.json.media.id },
    });
    assert.equal(msg.status, 201);

    const downOwner = await reqBytes(s.base, "GET", `/media/${intent.json.media.id}/download`, { token: s.alice.token });
    assert.equal(downOwner.status, 200);
    assert.equal(downOwner.headers.get("content-type"), "image/png");
    assert.deepEqual(Array.from(downOwner.body), Array.from(PNG));

    const downMember = await reqBytes(s.base, "GET", `/media/${intent.json.media.id}/download`, { token: s.bob.token });
    assert.equal(downMember.status, 200);
    assert.deepEqual(Array.from(downMember.body), Array.from(PNG));

    const downEve = await reqBytes(s.base, "GET", `/media/${intent.json.media.id}/download`, { token: s.eve.token });
    assert.equal(downEve.status, 403);

    const delEve = await req(s.base, "DELETE", `/media/${intent.json.media.id}`, { token: s.eve.token });
    assert.equal(delEve.status, 403);

    const delOwner = await req(s.base, "DELETE", `/media/${intent.json.media.id}`, { token: s.alice.token });
    assert.equal(delOwner.status, 204);

    const downAfterDelete = await reqBytes(s.base, "GET", `/media/${intent.json.media.id}/download`, { token: s.alice.token });
    assert.equal(downAfterDelete.status, 404);
  } finally {
    await s.close();
  }
});

test("media: wrong-mime complete rejected + deleted; oversize intent rejected", async () => {
  const s = await startServer();
  try {
    const tooBig = await req(s.base, "POST", "/media/intents", {
      token: s.alice.token,
      json: { kind: "photo", mimeType: "image/png", sizeBytes: 26 * 1024 * 1024 },
    });
    assert.equal(tooBig.status, 400);
    assert.equal(tooBig.json.error.code, "validation_error");

    const intent = await req(s.base, "POST", "/media/intents", {
      token: s.alice.token,
      json: { kind: "photo", mimeType: "image/jpeg", sizeBytes: PNG.length },
    });
    assert.equal(intent.status, 201);
    const up = await req(s.base, "PUT", `/media/${intent.json.media.id}/upload`, { token: s.alice.token, body: PNG, contentType: "image/jpeg" });
    assert.equal(up.status, 204);
    const complete = await req(s.base, "POST", `/media/${intent.json.media.id}/complete`, { token: s.alice.token });
    assert.equal(complete.status, 400);
    assert.equal(complete.json.error.code, "mime_mismatch");

    const row = await s.db.queryOne<{ status: string; storage_key: string }>("SELECT status, storage_key FROM media_assets WHERE id = ?", [intent.json.media.id]);
    assert.equal(row?.status, "deleted");
    assert.equal((await s.storage.head(row!.storage_key)).exists, false);
  } finally {
    await s.close();
  }
});

test("media: abandoned pending sweep removes object+row", async () => {
  const s = await startServer();
  try {
    const intent = await req(s.base, "POST", "/media/intents", { token: s.alice.token, json: { kind: "photo", mimeType: "image/png", sizeBytes: PNG.length } });
    assert.equal(intent.status, 201);
    const up = await req(s.base, "PUT", `/media/${intent.json.media.id}/upload`, { token: s.alice.token, body: PNG, contentType: "image/png" });
    assert.equal(up.status, 204);

    await s.db.run("UPDATE media_assets SET created_at = ? WHERE id = ?", ["2000-01-01T00:00:00.000Z", intent.json.media.id]);
    const rowBefore = await s.db.queryOne<{ storage_key: string }>("SELECT storage_key FROM media_assets WHERE id = ?", [intent.json.media.id]);
    assert.ok(rowBefore);
    assert.equal((await s.storage.head(rowBefore!.storage_key)).exists, true);

    const result = await runMediaSweep(s.db, s.storage, 24);
    assert.equal(result.scanned, 1);
    assert.equal(result.deleted, 1);

    const rowAfter = await s.db.queryOne<{ id: string }>("SELECT id FROM media_assets WHERE id = ?", [intent.json.media.id]);
    assert.equal(rowAfter, null);
    assert.equal((await s.storage.head(rowBefore!.storage_key)).exists, false);
  } finally {
    await s.close();
  }
});

test("media: non-owner cannot complete; non-member cannot download ready media not in their convo", async () => {
  const s = await startServer();
  try {
    const intent = await req(s.base, "POST", "/media/intents", { token: s.alice.token, json: { kind: "photo", mimeType: "image/png", sizeBytes: PNG.length } });
    assert.equal(intent.status, 201);
    await req(s.base, "PUT", `/media/${intent.json.media.id}/upload`, { token: s.alice.token, body: PNG, contentType: "image/png" });

    const completeByBob = await req(s.base, "POST", `/media/${intent.json.media.id}/complete`, { token: s.bob.token });
    assert.equal(completeByBob.status, 403);

    // alice completes
    const complete = await req(s.base, "POST", `/media/${intent.json.media.id}/complete`, { token: s.alice.token });
    assert.equal(complete.status, 200);

    // bob is not a member of any convo containing this media (not attached) => 403
    const downBob = await reqBytes(s.base, "GET", `/media/${intent.json.media.id}/download`, { token: s.bob.token });
    assert.equal(downBob.status, 403);
  } finally {
    await s.close();
  }
});
