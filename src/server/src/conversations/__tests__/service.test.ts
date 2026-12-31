import { before, after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrate } from "../../db/migrate.ts";
import { openSqlite } from "../../db/adapters/sqlite.ts";
import type { Db } from "../../db/types.ts";
import { signup } from "../../auth/service.ts";
import {
  addConversationMember,
  createConversation,
  createNote,
  deleteNote,
  getConversation,
  getMyActiveNote,
  getUserActiveNote,
  listConversationMembers,
  listMyConversations,
  markConversationRead,
  patchMyMembership,
  removeConversationMember,
} from "../service.ts";

const migrationsDir = path.resolve(import.meta.dirname, "../../../migrations");

async function makeUser(db: Db, username: string) {
  const r = await signup(db, { username, password: "password123" });
  assert.equal(r.ok, true);
  if (!r.ok) throw new Error("signup failed");
  return { user: r.value.user, token: r.value.token, auth: `Bearer ${r.value.token}` };
}

describe("conversations + notes service (sqlite)", () => {
  let db: Db;
  let dir: string;
  let alice: Awaited<ReturnType<typeof makeUser>>;
  let bob: Awaited<ReturnType<typeof makeUser>>;
  let cara: Awaited<ReturnType<typeof makeUser>>;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-t6-"));
    db = openSqlite(path.join(dir, "test.db"));
    await migrate(db, migrationsDir);
    alice = await makeUser(db, "alice");
    bob = await makeUser(db, "bob");
    cara = await makeUser(db, "cara");
  });

  after(async () => {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("unauthenticated -> 401", async () => {
    const r = await listMyConversations(db, undefined);
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.status, 401);
  });

  test("create DM and list", async () => {
    const r = await createConversation(db, alice.auth, { kind: "dm", participantUserId: bob.user.id });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.value.conversation.kind, "dm");
    assert.equal(r.value.conversation.title, null);

    const listA = await listMyConversations(db, alice.auth);
    assert.equal(listA.ok, true);
    if (!listA.ok) return;
    assert.equal(listA.value.items.length, 1);
    assert.equal(listA.value.items[0]?.id, r.value.conversation.id);

    const listB = await listMyConversations(db, bob.auth);
    assert.equal(listB.ok, true);
    if (!listB.ok) return;
    assert.equal(listB.value.items.length, 1);

    // idempotent DM creation returns existing
    const r2 = await createConversation(db, alice.auth, { kind: "dm", participantUserId: bob.user.id });
    assert.equal(r2.ok, true);
    if (!r2.ok) return;
    assert.equal(r2.value.conversation.id, r.value.conversation.id);
  });

  test("DM member can read; non-member gets 403", async () => {
    const dm = await createConversation(db, alice.auth, { kind: "dm", participantUserId: bob.user.id });
    assert.equal(dm.ok, true);
    if (!dm.ok) return;
    const id = dm.value.conversation.id;

    const okRead = await getConversation(db, bob.auth, id);
    assert.equal(okRead.ok, true);

    const noRead = await getConversation(db, cara.auth, id);
    assert.equal(noRead.ok, false);
    if (noRead.ok) return;
    assert.equal(noRead.status, 403);

    const noMembers = await listConversationMembers(db, cara.auth, id);
    assert.equal(noMembers.ok, false);
    if (noMembers.ok) return;
    assert.equal(noMembers.status, 403);

    const noAdd = await addConversationMember(db, cara.auth, id, { userId: cara.user.id });
    assert.equal(noAdd.ok, false);
    if (noAdd.ok) return;
    assert.equal(noAdd.status, 403);
  });

  test("create group, add/remove member, nickname override, mark-read", async () => {
    const g = await createConversation(db, alice.auth, {
      kind: "group",
      title: "Test Group",
      participantUserIds: [bob.user.id],
    });
    assert.equal(g.ok, true);
    if (!g.ok) return;
    const id = g.value.conversation.id;
    assert.equal(g.value.conversation.kind, "group");
    assert.equal(g.value.conversation.title, "Test Group");

    // add member
    const added = await addConversationMember(db, alice.auth, id, { userId: cara.user.id });
    assert.equal(added.ok, true);
    if (!added.ok) return;
    assert.equal(added.value.member.userId, cara.user.id);

    const members = await listConversationMembers(db, bob.auth, id);
    assert.equal(members.ok, true);
    if (!members.ok) return;
    assert.equal(members.value.items.length, 3);

    // nickname override
    const patched = await patchMyMembership(db, bob.auth, id, { nicknameOverride: "Bobby" });
    assert.equal(patched.ok, true);
    if (!patched.ok) return;
    assert.equal(patched.value.member.nicknameOverride, "Bobby");

    // mark read
    const readAt = "2026-12-31T12:00:00.000Z";
    const read = await markConversationRead(db, bob.auth, id, { lastReadAt: readAt });
    assert.equal(read.ok, true);
    if (!read.ok) return;
    assert.equal(read.value.member.lastReadAt, readAt);

    // mark read default (now)
    const readNow = await markConversationRead(db, alice.auth, id, {});
    assert.equal(readNow.ok, true);
    if (!readNow.ok) return;
    assert.ok(readNow.value.member.lastReadAt);
    assert.notEqual(readNow.value.member.lastReadAt, null);

    // non-member cannot patch/read
    const dave = await makeUser(db, "dave");
    const noPatch = await patchMyMembership(db, dave.auth, id, { nicknameOverride: "x" });
    assert.equal(noPatch.ok, false);
    if (noPatch.ok) return;
    assert.equal(noPatch.status, 403);

    const noMark = await markConversationRead(db, dave.auth, id, {});
    assert.equal(noMark.ok, false);
    if (noMark.ok) return;
    assert.equal(noMark.status, 403);

    // remove member
    const removed = await removeConversationMember(db, alice.auth, id, cara.user.id);
    assert.equal(removed.ok, true);

    const membersAfter = await listConversationMembers(db, alice.auth, id);
    assert.equal(membersAfter.ok, true);
    if (!membersAfter.ok) return;
    assert.equal(membersAfter.value.items.length, 2);
    assert.equal(membersAfter.value.items.some((m) => m.userId === cara.user.id), false);

    // removed member now forbidden
    const noRead = await getConversation(db, cara.auth, id);
    assert.equal(noRead.ok, false);
    if (noRead.ok) return;
    assert.equal(noRead.status, 403);
  });

  test("note create, active read, one-active-per-user, expiry, delete", async () => {
    const created = await createNote(db, alice.auth, { text: "hello world" });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.value.note.text, "hello world");
    assert.equal(created.value.note.userId, alice.user.id);
    // expires ~24h from now
    const expiresMs = new Date(created.value.note.expiresAt).getTime();
    const createdMs = new Date(created.value.note.createdAt).getTime();
    assert.ok(expiresMs - createdMs >= 23 * 60 * 60 * 1000);
    assert.ok(expiresMs - createdMs <= 25 * 60 * 60 * 1000);

    const mine = await getMyActiveNote(db, alice.auth);
    assert.equal(mine.ok, true);
    if (!mine.ok) return;
    assert.equal(mine.value.note?.id, created.value.note.id);

    // other authenticated user can read active note by user id
    const bobView = await getUserActiveNote(db, bob.auth, alice.user.id);
    assert.equal(bobView.ok, true);
    if (!bobView.ok) return;
    assert.equal(bobView.value.note?.id, created.value.note.id);

    // one active per user: creating another replaces
    const second = await createNote(db, alice.auth, { text: "second note" });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.notEqual(second.value.note.id, created.value.note.id);
    const mine2 = await getMyActiveNote(db, alice.auth);
    assert.equal(mine2.ok, true);
    if (!mine2.ok) return;
    assert.equal(mine2.value.note?.id, second.value.note.id);
    assert.equal(mine2.value.note?.text, "second note");

    // expiry: insert an already-expired note directly and confirm it's not returned
    await db.run(
      `INSERT INTO notes (id, user_id, body, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
      ["00000000-0000-4000-8000-000000000099", cara.user.id, "old", "2000-01-01T00:00:00.000Z", "2000-01-01T00:00:00.000Z"],
    );
    const caraNote = await getMyActiveNote(db, cara.auth);
    assert.equal(caraNote.ok, true);
    if (!caraNote.ok) return;
    assert.equal(caraNote.value.note, null);

    // delete
    const del = await deleteNote(db, alice.auth, second.value.note.id);
    assert.equal(del.ok, true);
    const mine3 = await getMyActiveNote(db, alice.auth);
    assert.equal(mine3.ok, true);
    if (!mine3.ok) return;
    assert.equal(mine3.value.note, null);

    // cannot delete someone else's note / not found
    const delMissing = await deleteNote(db, alice.auth, "00000000-0000-4000-8000-000000000099");
    assert.equal(delMissing.ok, false);
    if (delMissing.ok) return;
    assert.equal(delMissing.status, 404);
  });

  test("notes require auth (401) and validation", async () => {
    const noAuth = await createNote(db, undefined, { text: "x" });
    assert.equal(noAuth.ok, false);
    if (noAuth.ok) return;
    assert.equal(noAuth.status, 401);

    const bad = await createNote(db, alice.auth, { text: "" });
    assert.equal(bad.ok, false);
    if (bad.ok) return;
    assert.equal(bad.status, 400);

    const noAuthRead = await getUserActiveNote(db, undefined, alice.user.id);
    assert.equal(noAuthRead.ok, false);
    if (noAuthRead.ok) return;
    assert.equal(noAuthRead.status, 401);
  });
});
