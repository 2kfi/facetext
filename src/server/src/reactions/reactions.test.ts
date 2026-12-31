import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";

import { openSqlite } from "../db/adapters/sqlite.ts";
import { migrate } from "../db/migrate.ts";
import { createUser } from "../db/repos/users.ts";
import { createConversation } from "../db/repos/conversations.ts";
import { createSession } from "../db/repos/sessions.ts";
import { createMessageIdempotent } from "../db/repos/messages.ts";
import { generateToken, hashToken, sessionExpiry } from "../auth/token.ts";
import { sendError } from "../auth/http.ts";
import { handleMessageReactions, handleConversationReactions } from "../http/reactions.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../../migrations");

async function seedUser(db: any, username: string) {
  const user = await createUser(db, { username, password_hash: "hash-not-used" });
  const token = generateToken();
  await createSession(db, { user_id: user.id, token_hash: hashToken(token), expires_at: sessionExpiry() });
  return { user, token };
}

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-react-"));
  const db = openSqlite(path.join(tmp, "test.sqlite"));
  await migrate(db, migrationsDir);
  const alice = await seedUser(db, "alice");
  const bob = await seedUser(db, "bob");
  const eve = await seedUser(db, "eve");
  const convo = await createConversation(db, { kind: "dm", created_by: alice.user.id, memberIds: [alice.user.id, bob.user.id] });
  const msg = await createMessageIdempotent(db, {
    conversation_id: convo.id,
    sender_id: alice.user.id,
    client_message_id: "11111111-1111-4111-8111-111111111111",
    kind: "text",
    body: "hello",
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const p = url.pathname;
      const msgReact = /^\/messages\/([^/]+)\/reactions$/.exec(p);
      if (msgReact) return await handleMessageReactions(req, res, db, decodeURIComponent(msgReact[1]!));
      const convReact = /^\/conversations\/([^/]+)\/reactions$/.exec(p);
      if (convReact) return await handleConversationReactions(req, res, db, decodeURIComponent(convReact[1]!));
      sendError(res, 404, { code: "not_found", message: "Not found." });
    } catch (e) {
      if (!res.headersSent) sendError(res, 500, { code: "internal_error", message: "Internal server error." });
      else res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no addr");
  const base = `http://127.0.0.1:${addr.port}`;
  return {
    base, db, alice, bob, eve, convo, messageId: msg.message.id,
    async close() {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      await db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

async function req(base: string, method: string, p: string, opts?: { token?: string; json?: unknown }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers["authorization"] = `Bearer ${opts.token}`;
  const init: RequestInit = { method, headers };
  if (opts?.json !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(opts.json);
  }
  const res = await fetch(`${base}${p}`, init);
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json };
}

test("reactions: set/list/delete + upsert + membership 403", async () => {
  const s = await startServer();
  try {
    // non-member forbidden
    const forbidden = await req(s.base, "POST", `/messages/${s.messageId}/reactions`, { token: s.eve.token, json: { emoji: "❤" } });
    assert.equal(forbidden.status, 403);

    // set reaction
    const set = await req(s.base, "POST", `/messages/${s.messageId}/reactions`, { token: s.alice.token, json: { emoji: "❤" } });
    assert.equal(set.status, 200);
    assert.equal(set.json.reaction.messageId, s.messageId);
    assert.equal(set.json.reaction.userId, s.alice.user.id);
    assert.equal(set.json.reaction.emoji, "❤");

    // upsert same user different emoji
    const up = await req(s.base, "POST", `/messages/${s.messageId}/reactions`, { token: s.alice.token, json: { emoji: "🔥" } });
    assert.equal(up.status, 200);
    assert.equal(up.json.reaction.emoji, "🔥");

    // other member reacts
    const bob = await req(s.base, "POST", `/messages/${s.messageId}/reactions`, { token: s.bob.token, json: { emoji: "😂" } });
    assert.equal(bob.status, 200);

    // list
    const list = await req(s.base, "GET", `/messages/${s.messageId}/reactions`, { token: s.alice.token });
    assert.equal(list.status, 200);
    assert.equal(list.json.items.length, 2);
    const mine = list.json.items.find((r: any) => r.userId === s.alice.user.id);
    assert.equal(mine.emoji, "🔥");

    // conversation-level list
    const convoList = await req(s.base, "GET", `/conversations/${s.convo.id}/reactions`, { token: s.bob.token });
    assert.equal(convoList.status, 200);
    assert.equal(convoList.json.items.length, 2);

    // non-member cannot list
    const eveList = await req(s.base, "GET", `/messages/${s.messageId}/reactions`, { token: s.eve.token });
    assert.equal(eveList.status, 403);

    // delete mine
    const del = await req(s.base, "DELETE", `/messages/${s.messageId}/reactions`, { token: s.alice.token });
    assert.equal(del.status, 204);
    const list2 = await req(s.base, "GET", `/messages/${s.messageId}/reactions`, { token: s.alice.token });
    assert.equal(list2.json.items.length, 1);
    assert.equal(list2.json.items[0].userId, s.bob.user.id);
  } finally {
    await s.close();
  }
});
