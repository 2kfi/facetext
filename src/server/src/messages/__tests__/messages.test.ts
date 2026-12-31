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
import { createConversation, addMember } from "../../db/repos/conversations.ts";
import { createMediaAsset, markMediaAssetStatus } from "../../db/repos/media.ts";
import { handleMessages, handleConversationMessages } from "../../http/messages.ts";
import { sendError } from "../../auth/http.ts";
import { generateToken, hashToken, sessionExpiry } from "../../auth/token.ts";
import { createSession } from "../../db/repos/sessions.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../../../migrations");

type Db = ReturnType<typeof openSqlite>;

async function seedUser(db: Db, username: string) {
  const user = await createUser(db, { username, password_hash: "hash-not-used" });
  const token = generateToken();
  await createSession(db, { user_id: user.id, token_hash: hashToken(token), expires_at: sessionExpiry() });
  return { user, token };
}

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-msg-"));
  const db = openSqlite(path.join(tmp, "test.sqlite"));
  await migrate(db, migrationsDir);

  const alice = await seedUser(db, "alice");
  const bob = await seedUser(db, "bob");
  const eve = await seedUser(db, "eve");

  const convo = await createConversation(db, { kind: "dm", created_by: alice.user.id, memberIds: [alice.user.id, bob.user.id] });
  const otherConvo = await createConversation(db, { kind: "dm", created_by: alice.user.id, memberIds: [alice.user.id, eve.user.id] });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const p = url.pathname;
      if (p === "/messages") return await handleMessages(req, res, db);
      const m = /^\/conversations\/([^/]+)\/messages$/.exec(p);
      if (m) return await handleConversationMessages(req, res, db, m[1]!);
      sendError(res, 404, { code: "not_found", message: "Not found." });
    } catch {
      if (!res.headersSent) sendError(res, 500, { code: "internal_error", message: "Internal server error." });
      else res.end();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no addr");
  const base = `http://127.0.0.1:${addr.port}`;
  return {
    base,
    db,
    alice,
    bob,
    eve,
    convo,
    otherConvo,
    async close() {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      await db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

async function req(
  base: string,
  method: string,
  p: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers["authorization"] = `Bearer ${token}`;
  const init: RequestInit = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch(`${base}${p}`, init);
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json };
}

test("messages: send text, duplicate idempotent, authz, reply-to, media validation, cursor pagination", async () => {
  const s = await startServer();
  try {
    const convId = s.convo.id;
    const otherId = s.otherConvo.id;

    // send text message
    const send1 = await req(s.base, "POST", "/messages", {
      conversationId: convId,
      clientMessageId: "11111111-1111-4111-8111-111111111111",
      body: "hello",
    }, s.alice.token);
    assert.equal(send1.status, 201);
    assert.equal(send1.json.conversationId, convId);
    assert.equal(send1.json.senderId, s.alice.user.id);
    assert.equal(send1.json.body, "hello");
    assert.equal(send1.json.clientMessageId, "11111111-1111-4111-8111-111111111111");
    assert.equal(send1.json.mediaId, null);
    assert.equal(send1.json.replyToMessageId, null);
    assert.match(send1.json.id, /^[0-9a-f-]{36}$/);

    // duplicate clientMessageId returns same id (idempotent replay) - single row
    const send1dup = await req(s.base, "POST", "/messages", {
      conversationId: convId,
      clientMessageId: "11111111-1111-4111-8111-111111111111",
      body: "hello different payload ignored for idempotency",
    }, s.alice.token);
    assert.equal(send1dup.status, 200);
    assert.equal(send1dup.json.id, send1.json.id);
    assert.equal(send1dup.json.body, "hello"); // original stored body

    const rows = await s.db.query<{ id: string }>(
      "SELECT id FROM messages WHERE sender_id = ? AND client_message_id = ?",
      [s.alice.user.id, "11111111-1111-4111-8111-111111111111"],
    );
    assert.equal(rows.length, 1);

    // same clientMessageId reused in a different conversation by same sender => conflict
    const crossConvo = await req(s.base, "POST", "/messages", {
      conversationId: otherId,
      clientMessageId: "11111111-1111-4111-8111-111111111111",
      body: "cross",
    }, s.alice.token);
    assert.equal(crossConvo.status, 409);
    assert.equal(crossConvo.json.error.code, "client_message_id_conflict");

    // non-member 403
    const forbidden = await req(s.base, "POST", "/messages", {
      conversationId: convId,
      clientMessageId: "22222222-2222-4222-8222-222222222222",
      body: "intrude",
    }, s.eve.token);
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.json.error.code, "forbidden");

    // reply-to in wrong conversation rejected
    const msgInOther = await req(s.base, "POST", "/messages", {
      conversationId: otherId,
      clientMessageId: "33333333-3333-4333-8333-333333333333",
      body: "other convo",
    }, s.alice.token);
    assert.equal(msgInOther.status, 201);

    const badReply = await req(s.base, "POST", "/messages", {
      conversationId: convId,
      clientMessageId: "44444444-4444-4444-8444-444444444444",
      body: "reply wrong convo",
      replyToMessageId: msgInOther.json.id,
    }, s.alice.token);
    assert.equal(badReply.status, 400);
    assert.equal(badReply.json.error.code, "validation_error");

    // mediaId not-ready/missing rejected
    const missingMedia = await req(s.base, "POST", "/messages", {
      conversationId: convId,
      clientMessageId: "55555555-5555-4555-8555-555555555555",
      mediaId: "66666666-6666-4666-8666-666666666666",
    }, s.alice.token);
    assert.equal(missingMedia.status, 400);

    const pending = await createMediaAsset(s.db, {
      owner_id: s.alice.user.id,
      kind: "image",
      mime_type: "image/png",
      size_bytes: 10,
      storage_key: "k-pending",
    });
    const notReady = await req(s.base, "POST", "/messages", {
      conversationId: convId,
      clientMessageId: "77777777-7777-4777-8777-777777777777",
      mediaId: pending.id,
    }, s.alice.token);
    assert.equal(notReady.status, 400);
    assert.equal(notReady.json.error.message.includes("not ready") || notReady.json.error.code === "validation_error", true);

    // media owned by other user rejected
    const bobMedia = await createMediaAsset(s.db, {
      owner_id: s.bob.user.id,
      kind: "image",
      mime_type: "image/png",
      size_bytes: 10,
      storage_key: "k-bob",
    });
    await markMediaAssetStatus(s.db, bobMedia.id, "ready");
    const notOwner = await req(s.base, "POST", "/messages", {
      conversationId: convId,
      clientMessageId: "88888888-8888-4888-8888-888888888888",
      mediaId: bobMedia.id,
    }, s.alice.token);
    assert.equal(notOwner.status, 403);

    // ready owned media accepted
    const ready = await createMediaAsset(s.db, {
      owner_id: s.alice.user.id,
      kind: "image",
      mime_type: "image/png",
      size_bytes: 10,
      storage_key: "k-ready",
    });
    await markMediaAssetStatus(s.db, ready.id, "ready");
    const sendMedia = await req(s.base, "POST", "/messages", {
      conversationId: convId,
      clientMessageId: "99999999-9999-4999-8999-999999999999",
      mediaId: ready.id,
      body: "with media",
    }, s.alice.token);
    assert.equal(sendMedia.status, 201);
    assert.equal(sendMedia.json.mediaId, ready.id);

    // history cursor pagination returns pages without overlap/gaps
    // create enough messages for 2 pages
    for (let i = 0; i < 4; i++) {
      const r = await req(s.base, "POST", "/messages", {
        conversationId: convId,
        clientMessageId: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${i}`,
        body: `m${i}`,
      }, s.alice.token);
      assert.equal(r.status, 201);
    }

    const page1 = await req(s.base, "GET", `/messages?conversationId=${convId}&limit=3`, undefined, s.alice.token);
    assert.equal(page1.status, 200);
    assert.equal(page1.json.items.length, 3);
    assert.equal(typeof page1.json.nextCursor, "string");
    // newest first
    const t0 = Date.parse(page1.json.items[0].createdAt);
    const t1 = Date.parse(page1.json.items[1].createdAt);
    const t2 = Date.parse(page1.json.items[2].createdAt);
    assert.ok(t0 >= t1 && t1 >= t2);

    const page2 = await req(s.base, "GET", `/messages?conversationId=${convId}&limit=3&cursor=${page1.json.nextCursor}`, undefined, s.alice.token);
    assert.equal(page2.status, 200);
    assert.equal(page2.json.items.length, 3);
    // 6 total messages => exactly 2 pages of 3, no third page
    assert.equal(page2.json.nextCursor, null);

    const ids = [...page1.json.items, ...page2.json.items].map((m: any) => m.id);
    const unique = new Set(ids);
    assert.equal(unique.size, ids.length, "no overlap across pages");

    // ensure all messages in convo are present across pages (we created 1 initial + 1 media + 4 = 6; plus badReply not created)
    const all = await req(s.base, "GET", `/conversations/${convId}/messages?limit=100`, undefined, s.alice.token);
    assert.equal(all.status, 200);
    assert.equal(all.json.items.length, 6);
    const allIds = new Set(all.json.items.map((m: any) => m.id));
    for (const id of ids) assert.ok(allIds.has(id), `paged id ${id} in full list`);

    // non-member cannot read history
    const eveRead = await req(s.base, "GET", `/messages?conversationId=${convId}&limit=10`, undefined, s.eve.token);
    assert.equal(eveRead.status, 403);

    // unauthenticated rejected
    const noAuth = await req(s.base, "POST", "/messages", {
      conversationId: convId,
      clientMessageId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      body: "no auth",
    });
    assert.equal(noAuth.status, 401);

    console.log("MSG_TEST_OK");
  } finally {
    await s.close();
  }
});
