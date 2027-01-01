import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { Server as HttpServer } from "node:http";
import type { Db } from "../db/types.ts";
import { authenticateBearer } from "../auth/service.ts";
import { getClientIp } from "../auth/http.ts";
import { authIpLimiter } from "../auth/rate-limit.ts";
import { findMember, listConversationsForUser, listMembers } from "../db/repos/conversations.ts";
import { EPHEMERAL_WS_EVENT_TYPES } from "../../../shared/ws-events.ts";
import type { WsEnvelope } from "../../../shared/ws-events.ts";
import { LIVE_SESSION_MAX_PARTICIPANTS } from "../../../shared/live-session.ts";
import { LiveSessionRegistry } from "../live/registry.ts";
import {
  FrameParseError,
  WsFrameDecoder,
  computeAcceptKey,
  encodeClose,
  encodePong,
  encodeText,
  getSecWebSocketKey,
  isUpgradeRequest,
  rejectUpgrade,
  writeUpgrade,
} from "./protocol.ts";

type JsonObject = Record<string, unknown>;

interface Conn {
  socket: Duplex;
  userId: string;
  decoder: WsFrameDecoder;
  closed: boolean;
  /** Serializes frame processing per connection to avoid interleaved async handling. */
  queue: Promise<void>;
}

export interface WsGatewayHandle {
  /** Number of active sockets (all users). */
  connectionCount(): number;
  /** Number of users currently online (>=1 socket). */
  onlineUserCount(): number;
  /** For tests/diagnostics: whether a user is online. */
  isUserOnline(userId: string): boolean;
  /** Broadcast a JSON event to all connected members of a conversation. */
  broadcastToConversation(conversationId: string, event: JsonObject, excludeUserId?: string): Promise<void>;
  /** In-memory live session registry (authoritative). */
  readonly sessions: LiveSessionRegistry;
  close(): Promise<void>;
}

export interface AttachWebSocketGatewayOptions {
  /**
   * Optional hook for durable message:send events. Ticket 8 does not persist messages;
   * Chief/T7 may wire this to the message service + broadcast message:created.
   * The hook receives the parsed event (validated as object with type=message:send) and sender userId.
   */
  onMessageSend?: (event: JsonObject, ctx: { userId: string; db: Db }) => Promise<void> | void;
  /** Called for unexpected internal errors. MUST NOT include event payloads. */
  onError?: (info: { area: string; message: string }) => void;
}

const MAX_SOCKETS_PER_USER = 8;

export function attachWebSocketGateway(
  server: HttpServer,
  db: Db,
  opts: AttachWebSocketGatewayOptions = {},
): WsGatewayHandle {
  const sessions = new LiveSessionRegistry();
  const connsByUser = new Map<string, Set<Conn>>();
  const allConns = new Set<Conn>();
  let closed = false;

  sessions.onSessionEnded = (snap, reason) => {
    const payload: JsonObject = {
      type: "live:end",
      conversationId: snap.conversationId,
      sessionId: snap.sessionId,
      fromUserId: "system",
      reason,
    };
    for (const uid of snap.participantIds) sendToUser(uid, payload);
  };

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void handleUpgrade(req, socket, head).catch(() => {
      // Never leak details; rejectUpgrade/destroy handled inside where possible.
      try { socket.destroy(); } catch { /* ignore */ }
    });
  };

  async function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (closed) {
      rejectUpgrade(socket, 503, "Server shutting down.");
      return;
    }
    if (!isUpgradeRequest(req)) {
      rejectUpgrade(socket, 400, "Invalid WebSocket upgrade request.");
      return;
    }

    const key = getSecWebSocketKey(req);
    if (!key) {
      rejectUpgrade(socket, 400, "Missing or invalid Sec-WebSocket-Key.");
      return;
    }

    // Rate-limit before auth to limit brute force / unauthenticated upgrade DoS.
    const ip = getClientIp(req);
    const rl = authIpLimiter.check(`ws:ip:${ip}`);
    if (!rl.ok) {
      rejectUpgrade(socket, 429, "Too many requests.", { "Retry-After": String(rl.retryAfterSeconds) });
      return;
    }

    const tokenInfo = getBearerTokenFromUpgrade(req);
    if (!tokenInfo) {
      rejectUpgrade(socket, 401, "Missing or invalid credentials.");
      return;
    }

    const auth = await authenticateBearer(db, `Bearer ${tokenInfo.token}`);
    if (!auth.ok) {
      rejectUpgrade(socket, 401, "Unauthorized.");
      return;
    }

    const userId = auth.value.user.id;
    const existing = connsByUser.get(userId);
    if (existing && existing.size >= MAX_SOCKETS_PER_USER) {
      rejectUpgrade(socket, 400, "Too many connections.");
      return;
    }

    writeUpgrade(socket, computeAcceptKey(key), tokenInfo.protocol);

    const conn: Conn = { socket, userId, decoder: new WsFrameDecoder(), closed: false, queue: Promise.resolve() };
    allConns.add(conn);
    let set = connsByUser.get(userId);
    if (!set) {
      set = new Set();
      connsByUser.set(userId, set);
    }
    const wasOffline = set.size === 0;
    set.add(conn);

    const enqueue = (chunk: Buffer) => {
      conn.queue = conn.queue
        .then(() => onData(conn, chunk))
        .catch(() => safeCloseConn(conn, 1011, "error"));
    };
    socket.on("data", enqueue);
    socket.on("close", () => { void onDisconnect(conn).catch(() => {}); });
    socket.on("end", () => { void onDisconnect(conn).catch(() => {}); });
    socket.on("error", () => { void onDisconnect(conn).catch(() => {}); });

    if (head.length > 0) enqueue(head);

    if (wasOffline) {
      await broadcastPresenceForUser(userId, "online");
    }
    // Send current online presence snapshot for user's conversations to this connection.
    await sendPresenceSnapshot(conn);
  }

  async function onData(conn: Conn, chunk: Buffer): Promise<void> {
    if (conn.closed) return;
    let frames;
    try {
      frames = conn.decoder.push(chunk);
    } catch (e) {
      if (e instanceof FrameParseError) {
        safeCloseConn(conn, e.code, "protocol error");
      } else {
        safeCloseConn(conn, 1002, "protocol error");
      }
      return;
    }

    for (const frame of frames) {
      if (frame.opcode === 0x8) {
        safeCloseConn(conn, 1000, "");
        return;
      }
      if (frame.opcode === 0x9) {
        // ping -> pong
        safeSendRaw(conn, encodePong(frame.payload));
        continue;
      }
      if (frame.opcode === 0xa) {
        continue; // pong
      }
      if (frame.opcode !== 0x1) {
        safeCloseConn(conn, 1003, "unsupported");
        return;
      }
      await handleTextFrame(conn, frame.payload);
    }
  }

  async function handleTextFrame(conn: Conn, payload: Buffer): Promise<void> {
    // Never log payload.
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload.toString("utf8"));
    } catch {
      sendWsError(conn, "invalid_json", "Invalid JSON message.");
      return;
    }
    if (!isObject(parsed) || typeof parsed.type !== "string") {
      sendWsError(conn, "invalid_event", "Invalid event.");
      return;
    }
    const type = parsed.type;

    // Guard: do not allow clients to spoof server-originated presence events.
    if (type === "presence:update") {
      sendWsError(conn, "forbidden", "Event not allowed.");
      return;
    }

    try {
      if (type === "message:send") {
        if (opts.onMessageSend) await opts.onMessageSend(parsed, { userId: conn.userId, db });
        else sendWsError(conn, "unsupported", "message:send is not wired on this gateway.");
        return;
      }
      if (type === "signal:offer" || type === "signal:answer" || type === "signal:ice") {
        await handleSignal(conn, parsed, type);
        return;
      }
      if (type === "live:invite") {
        await handleLiveInvite(conn, parsed);
        return;
      }
      if (type === "live:accept") {
        await handleLiveAccept(conn, parsed);
        return;
      }
      if (type === "live:decline") {
        await handleLiveDecline(conn, parsed);
        return;
      }
      if (type === "live:end") {
        await handleLiveEnd(conn, parsed);
        return;
      }
      if (type === "draft:update") {
        await handleDraftUpdate(conn, parsed);
        return;
      }
      if (type === "draft:clear") {
        await handleDraftClear(conn, parsed);
        return;
      }
      if (type === "reaction:live") {
        await handleReactionLive(conn, parsed);
        return;
      }
      sendWsError(conn, "unknown_event", "Unknown event type.");
    } catch (e) {
      // Do not leak internals or payloads.
      opts.onError?.({ area: "handleTextFrame", message: safeErrorMessage(e) });
      sendWsError(conn, "internal_error", "Internal error.");
    }
  }

  async function handleSignal(conn: Conn, event: JsonObject, type: "signal:offer" | "signal:answer" | "signal:ice"): Promise<void> {
    const base = readSignalBase(event);
    if (!base) return sendWsError(conn, "invalid_event", "Invalid signal event.");
    if (base.fromUserId !== conn.userId) return sendWsError(conn, "forbidden", "fromUserId mismatch.");

    const member = await findMember(db, base.conversationId, conn.userId);
    if (!member) return sendWsError(conn, "forbidden", "Not a conversation member.");

    const targetMember = await findMember(db, base.conversationId, base.toUserId);
    if (!targetMember) return sendWsError(conn, "forbidden", "Target is not a conversation member.");

    const session = sessions.get(base.sessionId);
    if (!session || session.state === "ended" || session.conversationId !== base.conversationId) {
      return sendWsError(conn, "invalid_session", "Live session not found.");
    }
    if (!session.participants.has(conn.userId) || !session.participants.has(base.toUserId)) {
      return sendWsError(conn, "forbidden", "Signal relay requires active session participants.");
    }

    if (type === "signal:offer" || type === "signal:answer") {
      if (!isValidSdp(event.sdp)) return sendWsError(conn, "invalid_event", "Invalid SDP payload.");
    } else {
      if (!isValidIceCandidate(event.candidate)) return sendWsError(conn, "invalid_event", "Invalid ICE payload.");
    }

    // Relay only to target participant sockets. No logging of payload.
    sendToUser(base.toUserId, event);
  }

  async function handleLiveInvite(conn: Conn, event: JsonObject): Promise<void> {
    const base = readLiveBase(event);
    if (!base) return sendWsError(conn, "invalid_event", "Invalid live invite.");
    if (base.fromUserId !== conn.userId) return sendWsError(conn, "forbidden", "fromUserId mismatch.");
    if (!Array.isArray(event.toUserIds) || !event.toUserIds.every((v) => typeof v === "string")) {
      return sendWsError(conn, "invalid_event", "Invalid toUserIds.");
    }
    const toUserIds = [...new Set(event.toUserIds)].filter((id) => id !== conn.userId);
    if (toUserIds.length === 0) return sendWsError(conn, "invalid_event", "Invite requires at least one target.");
    if (toUserIds.length + 1 > LIVE_SESSION_MAX_PARTICIPANTS) {
      return sendWsError(conn, "cap_exceeded", "Live session participant cap exceeded.");
    }

    const member = await findMember(db, base.conversationId, conn.userId);
    if (!member) return sendWsError(conn, "forbidden", "Not a conversation member.");
    for (const id of toUserIds) {
      const m = await findMember(db, base.conversationId, id);
      if (!m) return sendWsError(conn, "forbidden", "Invite target is not a conversation member.");
    }

    const result = sessions.invite({
      sessionId: base.sessionId,
      conversationId: base.conversationId,
      fromUserId: conn.userId,
      toUserIds,
    });
    if (!result.ok) return sendWsError(conn, "live_error", mapLiveError(result.reason));

    // Notify invited users and host's other sockets.
    const payload: JsonObject = {
      type: "live:invite",
      conversationId: base.conversationId,
      sessionId: base.sessionId,
      fromUserId: conn.userId,
      toUserIds,
    };
    for (const id of toUserIds) sendToUser(id, payload);
    sendToUser(conn.userId, payload, conn);
  }

  async function handleLiveAccept(conn: Conn, event: JsonObject): Promise<void> {
    const base = readLiveBase(event);
    if (!base) return sendWsError(conn, "invalid_event", "Invalid live accept.");
    if (base.fromUserId !== conn.userId) return sendWsError(conn, "forbidden", "fromUserId mismatch.");
    const member = await findMember(db, base.conversationId, conn.userId);
    if (!member) return sendWsError(conn, "forbidden", "Not a conversation member.");

    const result = sessions.accept({
      sessionId: base.sessionId,
      conversationId: base.conversationId,
      userId: conn.userId,
    });
    if (!result.ok) return sendWsError(conn, "live_error", mapLiveError(result.reason));

    const payload: JsonObject = {
      type: "live:accept",
      conversationId: base.conversationId,
      sessionId: base.sessionId,
      fromUserId: conn.userId,
    };
    broadcastToSession(result.session.sessionId, payload);
  }

  async function handleLiveDecline(conn: Conn, event: JsonObject): Promise<void> {
    const base = readLiveBase(event);
    if (!base) return sendWsError(conn, "invalid_event", "Invalid live decline.");
    if (base.fromUserId !== conn.userId) return sendWsError(conn, "forbidden", "fromUserId mismatch.");
    const member = await findMember(db, base.conversationId, conn.userId);
    if (!member) return sendWsError(conn, "forbidden", "Not a conversation member.");

    const before = sessions.get(base.sessionId);
    const recipients = new Set<string>([conn.userId]);
    if (before) {
      for (const uid of before.participants) recipients.add(uid);
      for (const uid of before.invited) recipients.add(uid);
    }

    const result = sessions.decline({
      sessionId: base.sessionId,
      conversationId: base.conversationId,
      userId: conn.userId,
    });
    if (!result.ok) return sendWsError(conn, "live_error", mapLiveError(result.reason));

    const payload: JsonObject = {
      type: "live:decline",
      conversationId: base.conversationId,
      sessionId: base.sessionId,
      fromUserId: conn.userId,
      ...(typeof event.reason === "string" ? { reason: event.reason } : {}),
    };
    for (const uid of recipients) sendToUser(uid, payload);
  }

  async function handleLiveEnd(conn: Conn, event: JsonObject): Promise<void> {
    const base = readLiveBase(event);
    if (!base) return sendWsError(conn, "invalid_event", "Invalid live end.");
    if (base.fromUserId !== conn.userId) return sendWsError(conn, "forbidden", "fromUserId mismatch.");
    const member = await findMember(db, base.conversationId, conn.userId);
    if (!member) return sendWsError(conn, "forbidden", "Not a conversation member.");

    const sessionBefore = sessions.get(base.sessionId);
    const recipients = new Set<string>();
    if (sessionBefore) {
      for (const id of sessionBefore.participants) recipients.add(id);
      for (const id of sessionBefore.invited) recipients.add(id);
    }
    // Client-initiated ends must not spoof server reasons (timeout/disconnected/error).
    const reason: "cancelled" | "ended-by-user" =
      sessionBefore?.state === "offered" && sessionBefore.hostUserId === conn.userId
        ? "cancelled"
        : "ended-by-user";
    const result = sessions.end({
      sessionId: base.sessionId,
      conversationId: base.conversationId,
      userId: conn.userId,
      reason,
    });
    if (!result.ok) return sendWsError(conn, "live_error", mapLiveError(result.reason));

    const payload: JsonObject = {
      type: "live:end",
      conversationId: base.conversationId,
      sessionId: base.sessionId,
      fromUserId: conn.userId,
      reason,
    };
    for (const uid of recipients) sendToUser(uid, payload);
  }

  async function handleDraftUpdate(conn: Conn, event: JsonObject): Promise<void> {
    // Ephemeral: NEVER log payload / text.
    const base = readEphemeralBase(event);
    if (!base) return sendWsError(conn, "invalid_event", "Invalid draft update.");
    if (base.senderId !== conn.userId) return sendWsError(conn, "forbidden", "senderId mismatch.");
    if (!Number.isInteger(event.seq) || (event.seq as number) < 0) {
      return sendWsError(conn, "invalid_event", "Invalid seq.");
    }
    if (typeof event.text !== "string") {
      return sendWsError(conn, "invalid_event", "Invalid draft text.");
    }
    // Bound size (ephemeral but still protect memory).
    if ((event.text as string).length > 8000) {
      return sendWsError(conn, "invalid_event", "Draft too large.");
    }

    const member = await findMember(db, base.conversationId, conn.userId);
    if (!member) return sendWsError(conn, "forbidden", "Not a conversation member.");

    const session = sessions.get(base.sessionId);
    if (!session || session.state === "ended" || session.conversationId !== base.conversationId) {
      return sendWsError(conn, "invalid_session", "Live session not found.");
    }
    if (!session.participants.has(conn.userId)) {
      return sendWsError(conn, "forbidden", "Draft relay requires active session participant.");
    }

    const seqResult = sessions.noteDraftSeq(base.sessionId, conn.userId, event.seq as number);
    if (seqResult !== "ok") return; // stale/expired: drop silently

    // Relay to other session participants only (no payload logging).
    broadcastToSession(base.sessionId, {
      type: "draft:update",
      conversationId: base.conversationId,
      sessionId: base.sessionId,
      senderId: conn.userId,
      seq: event.seq,
      text: event.text,
    }, conn.userId);
  }

  async function handleDraftClear(conn: Conn, event: JsonObject): Promise<void> {
    const base = readEphemeralBase(event);
    if (!base) return sendWsError(conn, "invalid_event", "Invalid draft clear.");
    if (base.senderId !== conn.userId) return sendWsError(conn, "forbidden", "senderId mismatch.");
    const reason = event.reason;
    if (reason !== "sent" && reason !== "deleted" && reason !== "disconnected" && reason !== "session-ended") {
      return sendWsError(conn, "invalid_event", "Invalid draft clear reason.");
    }

    const member = await findMember(db, base.conversationId, conn.userId);
    if (!member) return sendWsError(conn, "forbidden", "Not a conversation member.");

    const session = sessions.get(base.sessionId);
    if (!session || session.state === "ended" || session.conversationId !== base.conversationId) {
      return sendWsError(conn, "invalid_session", "Live session not found.");
    }
    if (!session.participants.has(conn.userId)) {
      return sendWsError(conn, "forbidden", "Draft relay requires active session participant.");
    }

    sessions.clearDraftState(base.sessionId, conn.userId);
    broadcastToSession(base.sessionId, {
      type: "draft:clear",
      conversationId: base.conversationId,
      sessionId: base.sessionId,
      senderId: conn.userId,
      reason,
    }, conn.userId);
  }

  async function handleReactionLive(conn: Conn, event: JsonObject): Promise<void> {
    // Ephemeral: NEVER log payload.
    const base = readEphemeralBase(event);
    if (!base) return sendWsError(conn, "invalid_event", "Invalid reaction.");
    if (base.senderId !== conn.userId) return sendWsError(conn, "forbidden", "senderId mismatch.");
    if (typeof event.reaction !== "string" || event.reaction.length === 0 || event.reaction.length > 64) {
      return sendWsError(conn, "invalid_event", "Invalid reaction.");
    }
    if (typeof event.nonce !== "string" || event.nonce.length === 0 || event.nonce.length > 128) {
      return sendWsError(conn, "invalid_event", "Invalid nonce.");
    }

    const member = await findMember(db, base.conversationId, conn.userId);
    if (!member) return sendWsError(conn, "forbidden", "Not a conversation member.");

    const session = sessions.get(base.sessionId);
    if (!session || session.state === "ended" || session.conversationId !== base.conversationId) {
      return sendWsError(conn, "invalid_session", "Live session not found.");
    }
    if (!session.participants.has(conn.userId)) {
      return sendWsError(conn, "forbidden", "Reaction relay requires active session participant.");
    }

    broadcastToSession(base.sessionId, {
      type: "reaction:live",
      conversationId: base.conversationId,
      sessionId: base.sessionId,
      senderId: conn.userId,
      reaction: event.reaction,
      nonce: event.nonce,
    }, conn.userId);
  }

  async function onDisconnect(conn: Conn): Promise<void> {
    if (conn.closed) return;
    conn.closed = true;
    allConns.delete(conn);
    const set = connsByUser.get(conn.userId);
    if (set) {
      set.delete(conn);
      if (set.size === 0) connsByUser.delete(conn.userId);
    }

    const isLastConnection = !connsByUser.has(conn.userId);
    if (!isLastConnection) return;

    // Emit draft clears for any active session the user was participating in.
    // (ephemeral state is cleared by registry; we emit clear events so peers drop ghosts)
    for (const s of [...sessions.sessionsForUser(conn.userId)]) {
      if (s.participants.has(conn.userId) && s.state !== "ended") {
        sessions.clearDraftState(s.sessionId, conn.userId);
        broadcastToSession(s.sessionId, {
          type: "draft:clear",
          conversationId: s.conversationId,
          sessionId: s.sessionId,
          senderId: conn.userId,
          reason: "disconnected",
        }, conn.userId);
      }
    }

    const endedSnapshots = sessions.markDisconnected(conn.userId);
    for (const snap of endedSnapshots) {
      const payload: JsonObject = {
        type: "live:end",
        conversationId: snap.conversationId,
        sessionId: snap.sessionId,
        fromUserId: conn.userId,
        reason: "disconnected",
      };
      for (const uid of snap.participantIds) sendToUser(uid, payload);
    }

    await broadcastPresenceForUser(conn.userId, "offline");
  }

  function sendToUser(userId: string, event: JsonObject, exclude?: Conn): void {
    const set = connsByUser.get(userId);
    if (!set) return;
    const payload = encodeText(JSON.stringify(event));
    for (const c of set) {
      if (exclude && c === exclude) continue;
      safeSendRaw(c, payload);
    }
  }

  async function broadcastToConversation(conversationId: string, event: JsonObject, excludeUserId?: string): Promise<void> {
    const members = await listMembers(db, conversationId);
    const payload = encodeText(JSON.stringify(event));
    for (const m of members) {
      if (excludeUserId && m.user_id === excludeUserId) continue;
      const set = connsByUser.get(m.user_id);
      if (!set) continue;
      for (const c of set) safeSendRaw(c, payload);
    }
  }

  function broadcastToSession(sessionId: string, event: JsonObject, excludeUserId?: string): void {
    const session = sessions.get(sessionId);
    if (!session) return;
    for (const uid of session.participants) {
      if (excludeUserId && uid === excludeUserId) continue;
      sendToUser(uid, event);
    }
  }

  function broadcastToSessionOrIds(sessionId: string, event: JsonObject, extraUserIds: string[]): void {
    const session = sessions.get(sessionId);
    const ids = new Set<string>(extraUserIds);
    if (session) {
      for (const uid of session.participants) ids.add(uid);
      for (const uid of session.invited) ids.add(uid);
    }
    const payload = encodeText(JSON.stringify(event));
    for (const uid of ids) {
      const set = connsByUser.get(uid);
      if (!set) continue;
      for (const c of set) safeSendRaw(c, payload);
    }
  }

  async function broadcastPresenceForUser(userId: string, state: "online" | "offline"): Promise<void> {
    try {
      const convos = await listConversationsForUser(db, userId);
      for (const convo of convos) {
        const members = await listMembers(db, convo.id);
        const payload = JSON.stringify({
          type: "presence:update",
          conversationId: convo.id,
          userId,
          state,
          at: new Date().toISOString(),
        });
        const raw = encodeText(payload);
        for (const m of members) {
          if (m.user_id === userId) continue;
          const set = connsByUser.get(m.user_id);
          if (!set) continue;
          for (const c of set) safeSendRaw(c, raw);
        }
      }
    } catch (e) {
      opts.onError?.({ area: "presence", message: safeErrorMessage(e) });
    }
  }

  async function sendPresenceSnapshot(conn: Conn): Promise<void> {
    try {
      const convos = await listConversationsForUser(db, conn.userId);
      for (const convo of convos) {
        const members = await listMembers(db, convo.id);
        for (const m of members) {
          if (m.user_id === conn.userId) continue;
          if (!connsByUser.has(m.user_id)) continue;
          const payload = encodeText(JSON.stringify({
            type: "presence:update",
            conversationId: convo.id,
            userId: m.user_id,
            state: "online",
            at: new Date().toISOString(),
          }));
          safeSendRaw(conn, payload);
        }
      }
    } catch (e) {
      opts.onError?.({ area: "presence_snapshot", message: safeErrorMessage(e) });
    }
  }

  function sendWsError(conn: Conn, code: string, message: string): void {
    const payload = encodeText(JSON.stringify({ type: "error", code, message }));
    safeSendRaw(conn, payload);
  }

  function safeSendRaw(conn: Conn, data: Buffer): void {
    if (conn.closed) return;
    try {
      conn.socket.write(data);
    } catch {
      safeCloseConn(conn, 1011, "error");
    }
  }

  function safeCloseConn(conn: Conn, code = 1000, reason = ""): void {
    if (conn.closed) {
      try { conn.socket.destroy(); } catch { /* ignore */ }
      return;
    }
    try {
      conn.socket.write(encodeClose(code, reason));
    } catch {
      // ignore
    }
    try {
      conn.socket.destroy();
    } catch {
      // ignore
    }
    void onDisconnect(conn).catch(() => {});
  }

  server.on("upgrade", onUpgrade);

  // Periodic stale sweep (defensive; timers also handle most cases).
  const sweepTimer = setInterval(() => {
    try { sessions.sweep(); } catch { /* ignore */ }
  }, 60_000);
  (sweepTimer as unknown as { unref?: () => void }).unref?.();

  return {
    connectionCount() { return allConns.size; },
    onlineUserCount() { return connsByUser.size; },
    isUserOnline(userId: string) { return connsByUser.has(userId); },
    broadcastToConversation,
    sessions,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(sweepTimer);
      server.off("upgrade", onUpgrade);
      for (const conn of [...allConns]) {
        try { conn.socket.write(encodeClose(1001, "server closing")); } catch { /* ignore */ }
        try { conn.socket.destroy(); } catch { /* ignore */ }
        conn.closed = true;
      }
      allConns.clear();
      connsByUser.clear();
      sessions.dispose();
    },
  };
}

function getBearerTokenFromUpgrade(req: IncomingMessage): { token: string; protocol?: string } | null {
  // Prefer Authorization header / Sec-WebSocket-Protocol; query token is a browser fallback
  // (browser WS API cannot set custom headers). Never log req.url or token values.

  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    const token = m?.[1]?.trim();
    if (token && token.length >= 20 && token.length <= 512) return { token };
  }

  const protoHeader = req.headers["sec-websocket-protocol"];
  if (typeof protoHeader === "string") {
    const offers = protoHeader.split(",").map((s) => s.trim()).filter(Boolean);
    for (const offer of offers) {
      const m = /^(?:bearer|access_token)\.(.+)$/i.exec(offer);
      const token = m?.[1]?.trim();
      if (token && token.length >= 20 && token.length <= 512) return { token, protocol: offer };
    }
  }

  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const qp = url.searchParams.get("token");
    if (qp && qp.trim()) {
      const t = qp.trim();
      if (t.length >= 20 && t.length <= 512) return { token: t };
    }
  } catch {
    // ignore
  }
  return null;
}

function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readLiveBase(event: JsonObject): { conversationId: string; sessionId: string; fromUserId: string } | null {
  if (typeof event.conversationId !== "string" || !isUuid(event.conversationId)) return null;
  if (typeof event.sessionId !== "string" || !isUuid(event.sessionId)) return null;
  if (typeof event.fromUserId !== "string" || !isUuid(event.fromUserId)) return null;
  return { conversationId: event.conversationId, sessionId: event.sessionId, fromUserId: event.fromUserId };
}

function readEphemeralBase(event: JsonObject): { conversationId: string; sessionId: string; senderId: string } | null {
  if (typeof event.conversationId !== "string" || !isUuid(event.conversationId)) return null;
  if (typeof event.sessionId !== "string" || !isUuid(event.sessionId)) return null;
  if (typeof event.senderId !== "string" || !isUuid(event.senderId)) return null;
  return { conversationId: event.conversationId, sessionId: event.sessionId, senderId: event.senderId };
}

function readSignalBase(event: JsonObject): { conversationId: string; sessionId: string; fromUserId: string; toUserId: string } | null {
  const base = readLiveBase(event);
  if (!base) return null;
  if (typeof event.toUserId !== "string" || !isUuid(event.toUserId)) return null;
  if (event.toUserId === base.fromUserId) return null;
  return { ...base, toUserId: event.toUserId };
}

function isValidSdp(v: unknown): boolean {
  if (!isObject(v)) return false;
  if (v.type !== "offer" && v.type !== "answer") return false;
  if (typeof v.sdp !== "string" || v.sdp.length === 0 || v.sdp.length > 200_000) return false;
  return true;
}

function isValidIceCandidate(v: unknown): boolean {
  if (!isObject(v)) return false;
  if (typeof v.candidate !== "string" || v.candidate.length === 0 || v.candidate.length > 10_000) return false;
  if (v.sdpMid !== undefined && v.sdpMid !== null && typeof v.sdpMid !== "string") return false;
  if (v.sdpMLineIndex !== undefined && v.sdpMLineIndex !== null && (!Number.isInteger(v.sdpMLineIndex) || (v.sdpMLineIndex as number) < 0)) return false;
  if (v.usernameFragment !== undefined && v.usernameFragment !== null && typeof v.usernameFragment !== "string") return false;
  return true;
}


function mapLiveError(reason: string): string {
  switch (reason) {
    case "cap_exceeded": return "Live session participant cap exceeded.";
    case "not_invited": return "Not invited to this live session.";
    case "not_participant": return "Not a live session participant.";
    case "not_found": return "Live session not found.";
    case "session_ended": return "Live session has ended.";
    case "session_conflict": return "Live session does not match conversation.";
    case "no_invitees": return "Invite requires at least one target.";
    default: return "Live session request rejected.";
  }
}

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

function safeErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  return "error";
}
