import { before, after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrate } from "../migrate.ts";
import { openSqlite } from "../adapters/sqlite.ts";
import { openPostgres } from "../adapters/postgres.ts";
import type { Db } from "../types.ts";
import * as users from "../repos/users.ts";
import * as sessions from "../repos/sessions.ts";
import * as conversations from "../repos/conversations.ts";
import * as messages from "../repos/messages.ts";
import * as notes from "../repos/notes.ts";
import * as media from "../repos/media.ts";

const migrationsDir = path.resolve(import.meta.dirname, "../../../migrations");

async function runSuite(db: Db) {
  const applied = await migrate(db, migrationsDir);
  assert.ok(applied.length >= 1, "applies migrations");
  const applied2 = await migrate(db, migrationsDir);
  assert.equal(applied2.length, 0, "migrations are idempotent");

  // users
  const u1 = await users.createUser(db, { username: "alice", password_hash: "hash1", display_name: "Alice" });
  const u2 = await users.createUser(db, { username: "bob", password_hash: "hash2" });
  assert.equal(u1.username, "alice");
  assert.equal((await users.findUserById(db, u1.id))?.display_name, "Alice");
  assert.equal((await users.findUserByUsername(db, "bob"))?.id, u2.id);
  const u1b = await users.updateUserProfile(db, u1.id, { display_name: "Alice B" });
  assert.equal(u1b?.display_name, "Alice B");
  assert.equal((await users.findUserById(db, "nope")), null);

  // sessions
  const s1 = await sessions.createSession(db, {
    user_id: u1.id,
    token_hash: "tokhash1",
    expires_at: "2999-01-01T00:00:00.000Z",
  });
  assert.equal((await sessions.findActiveSessionByTokenHash(db, "tokhash1"))?.id, s1.id);
  assert.equal(await sessions.findActiveSessionByTokenHash(db, "tokhash1", "3000-01-01T00:00:00.000Z"), null);
  assert.equal(await sessions.revokeSession(db, s1.id), true);
  assert.equal((await sessions.findActiveSessionByTokenHash(db, "tokhash1")) , null);

  // media (create before message references it)
  const m1 = await media.createMediaAsset(db, {
    owner_id: u1.id,
    kind: "image",
    mime_type: "image/png",
    size_bytes: 123,
    storage_key: "k1",
  });
  assert.equal(m1.status, "pending");
  const m1ready = await media.markMediaAssetStatus(db, m1.id, "ready");
  assert.equal(m1ready?.status, "ready");
  const pendingOld = await media.listPendingMediaOlderThan(db, "2999-01-01T00:00:00.000Z");
  assert.equal(pendingOld.length, 0); // m1 is ready now

  // conversations + members
  const c1 = await conversations.createConversation(db, { kind: "dm", created_by: u1.id, memberIds: [u1.id, u2.id] });
  assert.equal(c1.kind, "dm");
  const member = await conversations.findMember(db, c1.id, u2.id);
  assert.ok(member);
  assert.equal((await conversations.findMember(db, c1.id, "nope")), null);
  const list = await conversations.listConversationsForUser(db, u1.id);
  assert.equal(list.length, 1);
  await conversations.updateMember(db, c1.id, u2.id, { nickname_override: "Bobby", last_read_at: "2026-01-01T00:00:00.000Z" });
  const member2 = await conversations.findMember(db, c1.id, u2.id);
  assert.equal(member2?.nickname_override, "Bobby");
  assert.equal(member2?.last_read_at, "2026-01-01T00:00:00.000Z");
  const members = await conversations.listMembers(db, c1.id);
  assert.equal(members.length, 2);

  // messages (idempotent)
  const msg1 = await messages.createMessageIdempotent(db, {
    conversation_id: c1.id,
    sender_id: u1.id,
    client_message_id: "cm1",
    body: "hello",
  });
  assert.equal(msg1.created, true);
  assert.equal(msg1.message.body, "hello");
  const msg1dup = await messages.createMessageIdempotent(db, {
    conversation_id: c1.id,
    sender_id: u1.id,
    client_message_id: "cm1",
    body: "hello-again",
  });
  assert.equal(msg1dup.created, false);
  assert.equal(msg1dup.message.id, msg1.message.id);
  assert.equal(msg1dup.message.body, "hello");

  await new Promise((r) => setTimeout(r, 5));

  const msg2 = await messages.createMessageIdempotent(db, {
    conversation_id: c1.id,
    sender_id: u2.id,
    client_message_id: "cm2",
    body: "hi",
    media_id: m1.id,
  });
  assert.equal(msg2.created, true);
  const hist = await messages.listMessages(db, { conversationId: c1.id, limit: 10 });
  assert.equal(hist.length, 2);
  // newest first
  assert.equal(hist[0]?.id, msg2.message.id);
  const histPage = await messages.listMessages(db, {
    conversationId: c1.id,
    limit: 1,
    beforeCreatedAt: msg2.message.created_at,
    beforeId: msg2.message.id,
  });
  assert.equal(histPage.length, 1);
  assert.equal(histPage[0]?.id, msg1.message.id);

  // notes
  const n1 = await notes.createNote(db, { user_id: u1.id, body: "note1", expires_at: "2999-01-01T00:00:00.000Z" });
  assert.equal((await notes.findActiveNoteForUser(db, u1.id))?.id, n1.id);
  assert.equal((await notes.findActiveNoteForUser(db, u1.id, "3000-01-01T00:00:00.000Z")), null);
  const active = await notes.listActiveNotesForUsers(db, [u1.id, u2.id]);
  assert.equal(active.length, 1);
  assert.equal(active[0]?.user_id, u1.id);
  assert.equal(await notes.deleteNote(db, n1.id, u1.id), true);
  assert.equal((await notes.findActiveNoteForUser(db, u1.id)), null);

  // membership removal
  assert.equal(await conversations.removeMember(db, c1.id, u2.id), true);
  assert.equal((await conversations.findMember(db, c1.id, u2.id)), null);
}

describe("db/sqlite", () => {
  let db!: Db;
  let dir!: string;
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-db-"));
    db = openSqlite(path.join(dir, "test.db"));
  });
  after(async () => {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  test("migrations + repos", async () => {
    await runSuite(db);
  });
});

const pgUrl = process.env.TEST_POSTGRES_URL;
describe("db/postgres", { skip: !pgUrl ? "TEST_POSTGRES_URL not set (set TEST_POSTGRES_URL to run Postgres leg)" : false }, () => {
  let db!: Db;
  before(async () => {
    db = openPostgres(pgUrl!);
    // clean schema for repeatable local runs
    await db.exec("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
  });
  after(async () => {
    await db.close();
  });
  test("migrations + repos", async () => {
    await runSuite(db);
  });
});
