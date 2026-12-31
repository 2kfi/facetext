import { before, after, afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { migrate } from "../../db/migrate.ts";
import { openSqlite } from "../../db/adapters/sqlite.ts";
import type { Db } from "../../db/types.ts";
import { signup } from "../../auth/service.ts";
import { createConversation } from "../../conversations/service.ts";
import { attachWebSocketGateway } from "../gateway.ts";
import { computeAcceptKey, encodeFrame, MAX_WS_MESSAGE_BYTES } from "../protocol.ts";

const migrationsDir = path.resolve(import.meta.dirname, "../../../migrations");

type WsEvent = Record<string, unknown>;

class TestWsClient {
  private socket: net.Socket;
  private buffer: Buffer = Buffer.alloc(0);
  private queue: WsEvent[] = [];
  private waiters: Array<(v: WsEvent) => void> = [];
  private closed = false;
  readonly rawFrames: Buffer[] = [];

  private constructor(socket: net.Socket, initial: Buffer) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("close", () => { this.closed = true; });
    socket.on("error", () => { this.closed = true; });
    if (initial.length > 0) this.onData(initial);
  }

  static async connect(port: number, token?: string, extraHeaders: Record<string, string> = {}): Promise<TestWsClient> {
    const key = Buffer.from(randomUUID() + randomUUID()).subarray(0, 16).toString("base64");
    const socket = net.createConnection({ host: "127.0.0.1", port });
    await once(socket, "connect");

    const qs = token ? `?token=${encodeURIComponent(token)}` : "";
    const lines = [
      `GET /ws${qs} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Version: 13",
      `Sec-WebSocket-Key: ${key}`,
      ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
      "",
      "",
    ];
    socket.write(lines.join("\r\n"));

    const buf = await readHttpUpgradeResponse(socket);
    const { status, headers, rest } = parseHttpResponse(buf);
    if (status !== 101) {
      socket.destroy();
      const err = new Error(`upgrade failed: ${status}`);
      (err as Error & { status?: number; body?: Buffer }).status = status;
      (err as Error & { status?: number; body?: Buffer }).body = rest;
      throw err;
    }
    const accept = String(headers["sec-websocket-accept"] ?? "");
    const expected = computeAcceptKey(key);
    assert.equal(accept, expected);
    return new TestWsClient(socket, rest);
  }

  static async connectRaw(port: number, reqLines: string[]): Promise<{ status: number; headers: Record<string, string>; body: Buffer; socket: net.Socket }> {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    await once(socket, "connect");
    socket.write(reqLines.join("\r\n"));
    const buf = await readHttpUpgradeResponse(socket);
    const { status, headers, rest } = parseHttpResponse(buf);
    return { status, headers, body: rest, socket };
  }

  send(obj: unknown): void {
    const payload = Buffer.from(JSON.stringify(obj), "utf8");
    const frame = encodeClientFrame(0x1, payload);
    this.socket.write(frame);
  }

  sendRaw(opcode: number, payload: Buffer): void {
    this.socket.write(encodeClientFrame(opcode, payload));
  }

  async next(timeoutMs = 2000): Promise<WsEvent> {
    if (this.queue.length > 0) return this.queue.shift()!;
    return await new Promise<WsEvent>((resolve, reject) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== onMsg);
        reject(new Error("timeout waiting for ws message"));
      }, timeoutMs);
      const onMsg = (v: WsEvent) => { clearTimeout(t); resolve(v); };
      this.waiters.push(onMsg);
    });
  }

  async nextWhere(predicate: (ev: WsEvent) => boolean, timeoutMs = 2000): Promise<WsEvent> {
    const deadline = Date.now() + timeoutMs;
    // check queued first
    for (let i = 0; i < this.queue.length; i++) {
      if (predicate(this.queue[i]!)) return this.queue.splice(i, 1)[0]!;
    }
    while (Date.now() < deadline) {
      const ev = await this.next(Math.max(1, deadline - Date.now()));
      if (predicate(ev)) return ev;
      // keep non-matching for later? drop to avoid memory; tests consume explicitly
    }
    throw new Error("timeout waiting for matching ws message");
  }

  async maybeNext(timeoutMs = 250): Promise<WsEvent | null> {
    if (this.queue.length > 0) return this.queue.shift()!;
    return await new Promise<WsEvent | null>((resolve) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== onMsg);
        resolve(null);
      }, timeoutMs);
      const onMsg = (v: WsEvent) => { clearTimeout(t); resolve(v); };
      this.waiters.push(onMsg);
    });
  }

  async expectNoMessage(predicate: (ev: WsEvent) => boolean, timeoutMs = 300): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const remaining = Math.max(1, deadline - Date.now());
      const ev = await this.maybeNext(Math.min(50, remaining));
      if (ev && predicate(ev)) {
        assert.fail(`unexpected message received: ${JSON.stringify({ type: ev.type })}`);
      }
    }
  }

  close(): void {
    try { this.sendRaw(0x8, Buffer.alloc(0)); } catch { /* ignore */ }
    try { this.socket.end(); } catch { /* ignore */ }
    try { this.socket.destroy(); } catch { /* ignore */ }
  }

  private onData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        len = Number(big);
        offset = 10;
      }
      if (this.buffer.length < offset + len) return;
      const payload = Buffer.from(this.buffer.subarray(offset, offset + len));
      this.buffer = this.buffer.subarray(offset + len);
      if (!fin) continue; // ignore fragmentation in test client
      if (opcode === 0x1) {
        const text = payload.toString("utf8");
        const obj = JSON.parse(text) as WsEvent;
        const waiter = this.waiters.shift();
        if (waiter) waiter(obj);
        else this.queue.push(obj);
      }
      // ignore ping/pong/close for queue
    }
  }
}

function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let headerLen = 2 + 4;
  if (len > 65535) headerLen = 10 + 4;
  else if (len > 125) headerLen = 4 + 4;
  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  let o = 2;
  if (len <= 125) {
    out[1] = 0x80 | len;
  } else if (len <= 65535) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
    o = 4;
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    o = 10;
  }
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  mask.copy(out, o);
  o += 4;
  for (let i = 0; i < payload.length; i++) out[o + i] = payload[i]! ^ mask[i & 3]!;
  return out;
}

async function readHttpUpgradeResponse(socket: net.Socket): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  return await new Promise<Buffer>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      const buf = Buffer.concat(chunks);
      const idx = buf.indexOf("\r\n\r\n");
      if (idx !== -1) {
        socket.off("data", onData);
        socket.off("error", onErr);
        resolve(buf);
      } else if (total > 32 * 1024) {
        socket.off("data", onData);
        socket.off("error", onErr);
        reject(new Error("upgrade response too large"));
      }
    };
    const onErr = (e: Error) => reject(e);
    socket.on("data", onData);
    socket.on("error", onErr);
  });
}

function parseHttpResponse(buf: Buffer): { status: number; headers: Record<string, string>; rest: Buffer } {
  const idx = buf.indexOf("\r\n\r\n");
  const head = buf.subarray(0, idx).toString("utf8");
  const rest = buf.subarray(idx + 4);
  const lines = head.split("\r\n");
  const status = Number(lines[0]?.split(" ")[1] ?? 0);
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  return { status, headers, rest };
}

async function makeUser(db: Db, username: string) {
  const r = await signup(db, { username, password: "password123" });
  assert.equal(r.ok, true);
  if (!r.ok) throw new Error("signup failed");
  return { user: r.value.user, token: r.value.token };
}

function isPresenceFor(ev: WsEvent, userId: string, state: string, conversationId?: string): boolean {
  if (ev.type !== "presence:update") return false;
  if (ev.userId !== userId || ev.state !== state) return false;
  if (conversationId && ev.conversationId !== conversationId) return false;
  return true;
}

describe("ws gateway (ticket 8)", () => {
  let db: Db;
  let dir: string;
  let server: http.Server;
  let port: number;
  let gateway: ReturnType<typeof attachWebSocketGateway>;
  let alice: Awaited<ReturnType<typeof makeUser>>;
  let bob: Awaited<ReturnType<typeof makeUser>>;
  let cara: Awaited<ReturnType<typeof makeUser>>;
  let dmId: string;
  let logs: string[];

  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  function captureLogs() {
    logs = [];
    const push = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
    console.log = push as typeof console.log;
    console.error = push as typeof console.error;
    console.warn = push as typeof console.warn;
    console.info = push as typeof console.info;
  }

  before(async () => {
    captureLogs();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-t8-"));
    db = openSqlite(path.join(dir, "test.db"));
    await migrate(db, migrationsDir);
    alice = await makeUser(db, "alice");
    bob = await makeUser(db, "bob");
    cara = await makeUser(db, "cara");

    const dm = await createConversation(db, `Bearer ${alice.token}`, { kind: "dm", participantUserId: bob.user.id });
    assert.equal(dm.ok, true);
    if (!dm.ok) throw new Error("dm failed");
    dmId = dm.value.conversation.id;

    server = http.createServer((_req, res) => { res.statusCode = 404; res.end(); });
    gateway = attachWebSocketGateway(server, db);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("no port");
    port = addr.port;
  });

  after(async () => {
    await gateway.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    console.log = orig.log;
    console.error = orig.error;
    console.warn = orig.warn;
    console.info = orig.info;
  });

  afterEach(() => {
    // no-op; logs accumulate for final scan
  });

  test("unauthenticated upgrade is rejected", async () => {
    await assert.rejects(() => TestWsClient.connect(port), (e: unknown) => {
      const err = e as Error & { status?: number };
      return err.message.includes("401");
    });

    // bad token
    await assert.rejects(() => TestWsClient.connect(port, "a".repeat(40)), (e: unknown) => {
      const err = e as Error & { status?: number };
      return err.message.includes("401");
    });
  });

  test("authed connects and receives presence snapshot; presence only to members", async () => {
    const bobWs = await TestWsClient.connect(port, bob.token);
    // bob connected first; no one else online
    const none = await bobWs.maybeNext(200);
    // may be nothing
    assert.equal(none === null || none.type === "presence:update", true);

    const aliceWs = await TestWsClient.connect(port, alice.token);
    // bob should see alice online for dm
    const bobSaw = await bobWs.next();
    assert.equal(isPresenceFor(bobSaw, alice.user.id, "online", dmId), true);

    // alice should get snapshot showing bob online
    const aliceSaw = await aliceWs.next();
    assert.equal(isPresenceFor(aliceSaw, bob.user.id, "online", dmId), true);

    // cara (not a member of dm) connects; should NOT receive alice/bob DM presence
    const caraWs = await TestWsClient.connect(port, cara.token);
    const caraMsg = await caraWs.maybeNext(250);
    // cara has no shared conversations; should get nothing
    assert.equal(caraMsg, null);

    // bob should not get cara presence (not a member of any shared convo)
    await bobWs.expectNoMessage((ev) => ev.type === "presence:update" && ev.userId === cara.user.id);

    // cleanup
    caraWs.close();
    aliceWs.close();
    // bob should see alice go offline
    const offline = await bobWs.next();
    assert.equal(isPresenceFor(offline, alice.user.id, "offline", dmId), true);
    bobWs.close();
  });

  test("invite -> accept -> live flow; signal relay only between participants; 7th join rejected", async () => {
    // build a group with 7 users (host + 6 invitees) to test cap, but easier: use 1 convo and cap enforcement
    const aliceWs = await TestWsClient.connect(port, alice.token);
    const bobWs = await TestWsClient.connect(port, bob.token);
    // drain presence messages
    await aliceWs.maybeNext(200); // bob online
    await bobWs.maybeNext(200); // alice online

    const sessionId = randomUUID();
    aliceWs.send({
      type: "live:invite",
      conversationId: dmId,
      sessionId,
      fromUserId: alice.user.id,
      toUserIds: [bob.user.id],
    });

    const bobInvite = await bobWs.nextWhere((ev) => ev.type === "live:invite");
    assert.equal(bobInvite.sessionId, sessionId);
    // alice also gets echo
    const aliceInviteEcho = await aliceWs.maybeNext(200);
    if (aliceInviteEcho) assert.equal(aliceInviteEcho.type, "live:invite");

    bobWs.send({
      type: "live:accept",
      conversationId: dmId,
      sessionId,
      fromUserId: bob.user.id,
    });

    const bobAccept = await bobWs.nextWhere((ev) => ev.type === "live:accept");
    assert.equal(bobAccept.fromUserId, bob.user.id);
    const aliceAccept = await aliceWs.nextWhere((ev) => ev.type === "live:accept");
    assert.equal(aliceAccept.type, "live:accept");

    // signal relay offer bob -> alice
    aliceWs.send({
      type: "signal:offer",
      conversationId: dmId,
      sessionId,
      fromUserId: alice.user.id,
      toUserId: bob.user.id,
      sdp: { type: "offer", sdp: "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\n" },
    });
    const offerMsg = await bobWs.nextWhere((ev) => ev.type === "signal:offer");
    assert.equal(offerMsg.fromUserId, alice.user.id);
    // alice should NOT receive her own signal
    await aliceWs.expectNoMessage((ev) => ev.type === "signal:offer");

    // signal answer bob -> alice
    bobWs.send({
      type: "signal:answer",
      conversationId: dmId,
      sessionId,
      fromUserId: bob.user.id,
      toUserId: alice.user.id,
      sdp: { type: "answer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\n" },
    });
    const answerMsg = await aliceWs.nextWhere((ev) => ev.type === "signal:answer");
    assert.equal(answerMsg.type, "signal:answer");

    // ICE
    bobWs.send({
      type: "signal:ice",
      conversationId: dmId,
      sessionId,
      fromUserId: bob.user.id,
      toUserId: alice.user.id,
      candidate: { candidate: "candidate:1 1 udp 2122260223 127.0.0.1 54321 typ host", sdpMid: "0" },
    });
    const iceMsg = await aliceWs.nextWhere((ev) => ev.type === "signal:ice");
    assert.equal(iceMsg.type, "signal:ice");

    // non-member/non-participant cannot relay signal
    const caraWs = await TestWsClient.connect(port, cara.token);
    await caraWs.maybeNext(200);
    caraWs.send({
      type: "signal:offer",
      conversationId: dmId,
      sessionId,
      fromUserId: cara.user.id,
      toUserId: alice.user.id,
      sdp: { type: "offer", sdp: "v=0\r\n" },
    });
    const caraErr = await caraWs.nextWhere((ev) => ev.type === "error");
    assert.equal(caraErr.code, "forbidden");

    // cap: 7th participant rejected. Create a session with 6 participants max.
    // Build a conversation with 7 members.
    const users = [alice, bob, cara];
    for (let i = 0; i < 4; i++) {
      const u = await makeUser(db, `extra${i}`);
      users.push(u);
    }
    // create group with alice as creator and others
    // need to use service to add all members (add members after create)
    // Easier: create group with 5 others (total 6 incl alice) then try 7th.
    const group = await createConversation(db, `Bearer ${alice.token}`, {
      kind: "group",
      title: "g",
      participantUserIds: users.slice(1, 6).map((u) => u.user.id), // alice + 5 = 6
    });
    assert.equal(group.ok, true);
    if (!group.ok) throw new Error("group failed");
    const groupId = group.value.conversation.id;

    // create 7th member
    const dave = await makeUser(db, "dave7");
    // add dave as 7th member to conversation (use repo/service via API level not available; do direct repo add)
    const { addMember } = await import("../../db/repos/conversations.ts");
    await addMember(db, groupId, dave.user.id);

    // Connect all 7
    const socks = [] as TestWsClient[];
    for (const u of users.slice(0, 6).concat([dave])) {
      socks.push(await TestWsClient.connect(port, u.token));
    }
    // drain presence noise
    for (const s of socks) await s.maybeNext(150);

    const bigSession = randomUUID();
    // alice invites 6 others (total 7) -> should fail cap
    socks[0]!.send({
      type: "live:invite",
      conversationId: groupId,
      sessionId: bigSession,
      fromUserId: alice.user.id,
      toUserIds: [bob.user.id, cara.user.id, users[3]!.user.id, users[4]!.user.id, users[5]!.user.id, dave.user.id],
    });
    const capErr = await socks[0]!.nextWhere((ev) => ev.type === "error");
    assert.equal(["live_error", "cap_exceeded"].includes(String(capErr.code)), true);
    assert.match(String(capErr.message), /cap/i);

    // invite 5 (total 6 incl host) -> ok
    socks[0]!.send({
      type: "live:invite",
      conversationId: groupId,
      sessionId: randomUUID(),
      fromUserId: alice.user.id,
      toUserIds: [bob.user.id, cara.user.id, users[3]!.user.id, users[4]!.user.id, users[5]!.user.id],
    });
    // bob should receive invite
    const invited = await socks[1]!.nextWhere((ev) => ev.type === "live:invite");
    assert.equal(invited.sessionId !== undefined, true);

    for (const s of socks) s.close();
    caraWs.close();
    aliceWs.close();
    bobWs.close();
  });

  test("draft relay to session participants only + seq/TTL expiry + clear on disconnect; no payloads logged", async () => {
    const aliceWs = await TestWsClient.connect(port, alice.token);
    const bobWs = await TestWsClient.connect(port, bob.token);
    const caraWs = await TestWsClient.connect(port, cara.token);
    await aliceWs.maybeNext(200);
    await bobWs.maybeNext(200);
    await caraWs.maybeNext(200);

    const sessionId = randomUUID();
    aliceWs.send({ type: "live:invite", conversationId: dmId, sessionId, fromUserId: alice.user.id, toUserIds: [bob.user.id] });
    await bobWs.next(); // invite
    await aliceWs.maybeNext(200);
    bobWs.send({ type: "live:accept", conversationId: dmId, sessionId, fromUserId: bob.user.id });
    await bobWs.next(); // accept
    await aliceWs.next(); // accept

    const secretDraft = "SUPER_SECRET_DRAFT_TEXT_123";
    const secretSdp = "v=0\r\nSECRET_SDP_SHOULD_NOT_LOG";

    // draft update from alice -> bob receives, cara does not
    aliceWs.send({
      type: "draft:update",
      conversationId: dmId,
      sessionId,
      senderId: alice.user.id,
      seq: 1,
      text: secretDraft,
    });
    const draft = await bobWs.nextWhere((ev) => ev.type === "draft:update");
    assert.equal(draft.senderId, alice.user.id);
    assert.equal(draft.text, secretDraft);
    await caraWs.expectNoMessage((ev) => ev.type === "draft:update");
    await aliceWs.expectNoMessage((ev) => ev.type === "draft:update");

    // stale seq ignored
    aliceWs.send({
      type: "draft:update",
      conversationId: dmId,
      sessionId,
      senderId: alice.user.id,
      seq: 1,
      text: "OLD",
    });
    await bobWs.expectNoMessage((ev) => ev.type === "draft:update" && ev.text === "OLD");

    // newer seq accepted
    aliceWs.send({
      type: "draft:update",
      conversationId: dmId,
      sessionId,
      senderId: alice.user.id,
      seq: 2,
      text: "NEWER",
    });
    const newer = await bobWs.nextWhere((ev) => ev.type === "draft:update" && ev.text === "NEWER");
    assert.equal(newer.text, "NEWER");

    // reaction live relayed to participants only
    bobWs.send({
      type: "reaction:live",
      conversationId: dmId,
      sessionId,
      senderId: bob.user.id,
      reaction: "❤",
      nonce: "n1",
    });
    const react = await aliceWs.nextWhere((ev) => ev.type === "reaction:live");
    assert.equal(react.reaction, "❤");
    await caraWs.expectNoMessage((ev) => ev.type === "reaction:live");

    // draft clear on disconnect: alice disconnects, bob gets draft:clear
    aliceWs.close();
    const clear = await bobWs.nextWhere((ev) => ev.type === "draft:clear" && ev.senderId === alice.user.id, 2000);
    assert.equal(clear.reason, "disconnected");

    // Also test TTL expiry: new session
    const alice2 = await TestWsClient.connect(port, alice.token);
    const bob2 = await TestWsClient.connect(port, bob.token);
    await alice2.maybeNext(300);
    await bob2.maybeNext(300);
    // drain disconnect/presence noise from prior sockets
    await bob2.maybeNext(300);
    await alice2.maybeNext(300);

    const s2 = randomUUID();
    alice2.send({ type: "live:invite", conversationId: dmId, sessionId: s2, fromUserId: alice.user.id, toUserIds: [bob.user.id] });
    await bob2.next();
    await alice2.maybeNext(200);
    bob2.send({ type: "live:accept", conversationId: dmId, sessionId: s2, fromUserId: bob.user.id });
    await bob2.next();
    await alice2.next();

    alice2.send({ type: "draft:update", conversationId: dmId, sessionId: s2, senderId: alice.user.id, seq: 1, text: "TTL_ME" });
    const ttlDraft = await bob2.nextWhere((ev) => ev.type === "draft:update" && ev.text === "TTL_ME");
    assert.equal(ttlDraft.type, "draft:update");

    // wait for TTL (4s) + margin; after expiry, seq 1 should no longer be considered stale-blocking? but more importantly state is expired.
    await new Promise((r) => setTimeout(r, 4300));
    // send seq 2 after expiry; server should accept because old state expired
    alice2.send({ type: "draft:update", conversationId: dmId, sessionId: s2, senderId: alice.user.id, seq: 2, text: "AFTER_TTL" });
    const afterTtl = await bob2.nextWhere((ev) => ev.type === "draft:update" && ev.text === "AFTER_TTL");
    assert.equal(afterTtl.text, "AFTER_TTL");

    // send a signal to prove SDP strings used in test weren't logged (we also send one here)
    alice2.send({
      type: "signal:offer",
      conversationId: dmId,
      sessionId: s2,
      fromUserId: alice.user.id,
      toUserId: bob.user.id,
      sdp: { type: "offer", sdp: secretSdp },
    });
    const offer = await bob2.nextWhere((ev) => ev.type === "signal:offer");
    assert.equal(offer.type, "signal:offer");

    alice2.close();
    bob2.close();
    caraWs.close();
    bobWs.close();

    // Scan captured logs for secret draft/SDP payloads
    const joined = logs.join("\n");
    assert.equal(joined.includes(secretDraft), false);
    assert.equal(joined.includes("SECRET_SDP_SHOULD_NOT_LOG"), false);
    assert.equal(joined.includes("TTL_ME"), false);
    assert.equal(joined.includes("AFTER_TTL"), false);
  });

  test("forbidden non-member relay rejected", async () => {
    const caraWs = await TestWsClient.connect(port, cara.token);
    await caraWs.maybeNext(200);
    const sessionId = randomUUID();
    caraWs.send({
      type: "live:invite",
      conversationId: dmId,
      sessionId,
      fromUserId: cara.user.id,
      toUserIds: [alice.user.id],
    });
    const err = await caraWs.nextWhere((ev) => ev.type === "error");
    assert.equal(err.code, "forbidden");
    caraWs.close();
  });
});
