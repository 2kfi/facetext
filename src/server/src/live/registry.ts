import { LIVE_SESSION_MAX_PARTICIPANTS } from "../../../shared/live-session.ts";
import type { LiveSessionEndReason, LiveSessionState } from "../../../shared/live-session.ts";

export const RECONNECT_GRACE_MS = 30_000;
export const STALE_SESSION_MS = 5 * 60_000;
export const DRAFT_TTL_MS = 4_000;

export interface LiveSession {
  sessionId: string;
  conversationId: string;
  hostUserId: string;
  state: LiveSessionState;
  participants: Set<string>;
  invited: Set<string>;
  createdAt: number;
  updatedAt: number;
}

interface DraftState {
  seq: number;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

export interface RelaySessionView {
  sessionId: string;
  conversationId: string;
  state: LiveSessionState;
  participants: ReadonlySet<string>;
}

export interface EndedSessionSnapshot {
  sessionId: string;
  conversationId: string;
  participantIds: string[];
}

function snapshot(s: LiveSession): EndedSessionSnapshot {
  return { sessionId: s.sessionId, conversationId: s.conversationId, participantIds: [...s.participants] };
}

export class LiveSessionRegistry {
  /** Optional hook invoked when a session ends (cleanup/timer paths). Must not log payloads. */
  onSessionEnded?: (snap: EndedSessionSnapshot, reason: LiveSessionEndReason) => void;
  private sessions = new Map<string, LiveSession>();
  private reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private staleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // sessionId -> senderId -> draft state (seq/TTL only, NO text)
  private draftState = new Map<string, Map<string, DraftState>>();

  get(sessionId: string): LiveSession | undefined {
    return this.sessions.get(sessionId);
  }

  getActiveForConversation(conversationId: string): LiveSession[] {
    return [...this.sessions.values()].filter(
      (s) => s.conversationId === conversationId && s.state !== "ended",
    );
  }

  sessionsForUser(userId: string): LiveSession[] {
    return [...this.sessions.values()].filter(
      (s) => s.state !== "ended" && (s.participants.has(userId) || s.invited.has(userId)),
    );
  }

  isParticipant(sessionId: string, userId: string): boolean {
    const s = this.sessions.get(sessionId);
    return !!s && s.state !== "ended" && s.participants.has(userId);
  }

  invite(input: {
    sessionId: string;
    conversationId: string;
    fromUserId: string;
    toUserIds: string[];
    now?: number;
  }): { ok: true; session: LiveSession } | { ok: false; reason: string } {
    const now = input.now ?? Date.now();
    const existing = this.sessions.get(input.sessionId);
    if (existing) {
      if (existing.conversationId !== input.conversationId) return { ok: false, reason: "session_conflict" };
      if (existing.state === "ended") return { ok: false, reason: "session_ended" };
      if (existing.hostUserId !== input.fromUserId && !existing.participants.has(input.fromUserId)) {
        return { ok: false, reason: "not_participant" };
      }
      for (const id of input.toUserIds) {
        if (existing.participants.has(id)) continue;
        if (existing.participants.size + existing.invited.size >= LIVE_SESSION_MAX_PARTICIPANTS) {
          // Allow if already invited; cap total potential/active participants.
        }
        existing.invited.add(id);
      }
      // Enforce cap on participants+invited unique count excluding host duplicates.
      const potential = new Set([...existing.participants, ...existing.invited]);
      if (potential.size > LIVE_SESSION_MAX_PARTICIPANTS) {
        // rollback added invites
        for (const id of input.toUserIds) {
          if (!existing.participants.has(id)) existing.invited.delete(id);
        }
        return { ok: false, reason: "cap_exceeded" };
      }
      existing.updatedAt = now;
      this.armStaleTimer(existing.sessionId);
      return { ok: true, session: existing };
    }

    const uniqueTo = [...new Set(input.toUserIds)].filter((id) => id !== input.fromUserId);
    const potentialCount = 1 + uniqueTo.length;
    if (potentialCount > LIVE_SESSION_MAX_PARTICIPANTS) return { ok: false, reason: "cap_exceeded" };
    if (potentialCount < 2) return { ok: false, reason: "no_invitees" };

    const session: LiveSession = {
      sessionId: input.sessionId,
      conversationId: input.conversationId,
      hostUserId: input.fromUserId,
      state: "offered",
      participants: new Set([input.fromUserId]),
      invited: new Set(uniqueTo),
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(session.sessionId, session);
    this.armStaleTimer(session.sessionId);
    return { ok: true, session };
  }

  accept(input: {
    sessionId: string;
    conversationId: string;
    userId: string;
    now?: number;
  }): { ok: true; session: LiveSession; reconnected: boolean } | { ok: false; reason: string } {
    const now = input.now ?? Date.now();
    const s = this.sessions.get(input.sessionId);
    if (!s) return { ok: false, reason: "not_found" };
    if (s.conversationId !== input.conversationId) return { ok: false, reason: "session_conflict" };
    if (s.state === "ended") return { ok: false, reason: "session_ended" };

    const wasReconnecting = this.hasReconnectTimer(s.sessionId, input.userId);
    const isParticipant = s.participants.has(input.userId);
    const isInvited = s.invited.has(input.userId);

    if (!isParticipant && !isInvited) return { ok: false, reason: "not_invited" };
    if (!isParticipant && s.participants.size >= LIVE_SESSION_MAX_PARTICIPANTS) {
      return { ok: false, reason: "cap_exceeded" };
    }

    s.invited.delete(input.userId);
    s.participants.add(input.userId);
    this.clearReconnectTimer(s.sessionId, input.userId);

    if (s.state === "offered" || s.state === "connecting") {
      s.state = s.participants.size >= 2 ? "live" : "connecting";
    } else if (s.state === "reconnecting") {
      // A participant returned; session becomes live if still has >=2 participants.
      s.state = s.participants.size >= 2 ? "live" : "reconnecting";
    }
    // if already live, remain live.
    s.updatedAt = now;
    this.armStaleTimer(s.sessionId);
    return { ok: true, session: s, reconnected: wasReconnecting || (isParticipant && s.state === "live") };
  }

  decline(input: {
    sessionId: string;
    conversationId: string;
    userId: string;
    now?: number;
  }): { ok: true; session: LiveSession; ended: boolean } | { ok: false; reason: string } {
    const now = input.now ?? Date.now();
    const s = this.sessions.get(input.sessionId);
    if (!s) return { ok: false, reason: "not_found" };
    if (s.conversationId !== input.conversationId) return { ok: false, reason: "session_conflict" };
    if (s.state === "ended") return { ok: false, reason: "session_ended" };

    const wasInvited = s.invited.delete(input.userId);
    const wasParticipant = s.participants.has(input.userId);
    if (!wasInvited && !wasParticipant) return { ok: false, reason: "not_invited" };

    if (wasParticipant && input.userId !== s.hostUserId) {
      // Non-host participant declining acts as leave.
      s.participants.delete(input.userId);
      this.clearReconnectTimer(s.sessionId, input.userId);
      this.clearDraftState(s.sessionId, input.userId);
    }

    s.updatedAt = now;
    // End if host declined/cancelled or nobody left to make session viable.
    const shouldEnd =
      (wasParticipant && input.userId === s.hostUserId) ||
      (s.participants.size < 2 && s.invited.size === 0);
    if (shouldEnd) {
      this.endSession(s.sessionId, "declined", now);
      return { ok: true, session: s, ended: true };
    }
    this.armStaleTimer(s.sessionId);
    return { ok: true, session: s, ended: false };
  }

  end(input: {
    sessionId: string;
    conversationId: string;
    userId: string;
    reason: LiveSessionEndReason;
    now?: number;
  }): { ok: true; session: LiveSession } | { ok: false; reason: string } {
    const now = input.now ?? Date.now();
    const s = this.sessions.get(input.sessionId);
    if (!s) return { ok: false, reason: "not_found" };
    if (s.conversationId !== input.conversationId) return { ok: false, reason: "session_conflict" };
    if (s.state === "ended") return { ok: true, session: s };
    if (!s.participants.has(input.userId)) return { ok: false, reason: "not_participant" };
    this.endSession(s.sessionId, input.reason, now);
    return { ok: true, session: s };
  }

  markDisconnected(userId: string, now = Date.now()): EndedSessionSnapshot[] {
    const ended: EndedSessionSnapshot[] = [];
    for (const s of [...this.sessions.values()]) {
      if (s.state === "ended") continue;
      if (!s.participants.has(userId)) {
        // If they were only invited, drop invite; no grace.
        if (s.invited.delete(userId)) {
          s.updatedAt = now;
          if (s.participants.size < 2 && s.invited.size === 0) {
            ended.push(snapshot(s));
            this.endSession(s.sessionId, "disconnected", now);
          }
        }
        continue;
      }
      // Participant disconnected: start grace.
      this.clearDraftState(s.sessionId, userId);
      this.clearReconnectTimer(s.sessionId, userId);
      s.state = "reconnecting";
      s.updatedAt = now;
      const key = this.reconnectKey(s.sessionId, userId);
      const timer = setTimeout(() => {
        this.reconnectTimers.delete(key);
        const endedNow = this.finalizeDisconnect(s.sessionId, userId);
        if (endedNow) {
          this.onSessionEnded?.(endedNow, "timeout");
        }
      }, RECONNECT_GRACE_MS);
      // do not keep process alive just for grace
      (timer as unknown as { unref?: () => void }).unref?.();
      this.reconnectTimers.set(key, timer);
    }
    return ended;
  }

  private finalizeDisconnect(sessionId: string, userId: string): EndedSessionSnapshot | null {
    const s = this.sessions.get(sessionId);
    if (!s || s.state === "ended") return null;
    if (!s.participants.has(userId)) return null;
    // Only remove if still disconnected (i.e. reconnect timer still belonged to disconnect).
    s.participants.delete(userId);
    this.clearDraftState(sessionId, userId);
    s.updatedAt = Date.now();
    if (s.participants.size === 0) {
      const snap = snapshot(s);
      this.endSession(sessionId, "disconnected");
      return snap;
    }
    if (s.participants.size < 2 && s.invited.size === 0) {
      const snap = snapshot(s);
      this.endSession(sessionId, "disconnected");
      return snap;
    }
    // Remaining participants still present; if nobody else is reconnecting, go live.
    const anyReconnecting = [...s.participants].some((p) => this.hasReconnectTimer(sessionId, p));
    s.state = anyReconnecting ? "reconnecting" : "live";
    this.armStaleTimer(sessionId);
    return null;
  }

  clearUserReconnects(userId: string): void {
    // No-op helper: actual restore happens via accept(). Kept for explicitness.
    void userId;
  }

  noteDraftSeq(sessionId: string, senderId: string, seq: number, now = Date.now()): "ok" | "stale" | "expired_or_missing" {
    if (!Number.isInteger(seq) || seq < 0) return "stale";
    const s = this.sessions.get(sessionId);
    if (!s || s.state === "ended") return "expired_or_missing";
    let bySender = this.draftState.get(sessionId);
    if (!bySender) {
      bySender = new Map();
      this.draftState.set(sessionId, bySender);
    }
    const existing = bySender.get(senderId);
    if (existing) {
      if (existing.expiresAt <= now) {
        this.clearDraftState(sessionId, senderId);
      } else if (seq <= existing.seq) {
        return "stale";
      }
    }
    // (re)arm TTL
    const prev = bySender.get(senderId);
    if (prev) clearTimeout(prev.timer);
    const timer = setTimeout(() => {
      this.clearDraftState(sessionId, senderId);
    }, DRAFT_TTL_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    bySender.set(senderId, { seq, expiresAt: now + DRAFT_TTL_MS, timer });
    return "ok";
  }

  clearDraftState(sessionId: string, senderId: string): void {
    const bySender = this.draftState.get(sessionId);
    const st = bySender?.get(senderId);
    if (st) clearTimeout(st.timer);
    bySender?.delete(senderId);
    if (bySender && bySender.size === 0) this.draftState.delete(sessionId);
  }

  clearAllDraftState(sessionId: string): void {
    const bySender = this.draftState.get(sessionId);
    if (!bySender) return;
    for (const st of bySender.values()) clearTimeout(st.timer);
    this.draftState.delete(sessionId);
  }

  endSession(sessionId: string, reason: LiveSessionEndReason, now = Date.now()): EndedSessionSnapshot | null {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    const snap = snapshot(s);
    s.state = "ended";
    s.updatedAt = now;
    s.invited.clear();
    const participants = [...s.participants];
    s.participants.clear();
    for (const p of participants) this.clearReconnectTimer(sessionId, p);
    this.clearAllDraftState(sessionId);
    this.clearStaleTimer(sessionId);
    this.sessions.delete(sessionId);
    return snap;
  }

  sweep(now = Date.now()): string[] {
    const ended: string[] = [];
    for (const s of [...this.sessions.values()]) {
      if (s.state === "ended") {
        const snap = this.endSession(s.sessionId, "timeout", now);
        if (snap) this.onSessionEnded?.(snap, "timeout");
        ended.push(s.sessionId);
        continue;
      }
      if (now - s.updatedAt > STALE_SESSION_MS) {
        const snap = this.endSession(s.sessionId, "timeout", now);
        if (snap) this.onSessionEnded?.(snap, "timeout");
        ended.push(s.sessionId);
      }
    }
    return ended;
  }

  dispose(): void {
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const timer of this.staleTimers.values()) clearTimeout(timer);
    this.staleTimers.clear();
    for (const bySender of this.draftState.values()) {
      for (const st of bySender.values()) clearTimeout(st.timer);
    }
    this.draftState.clear();
    this.sessions.clear();
  }

  private reconnectKey(sessionId: string, userId: string): string {
    return `${sessionId}\n${userId}`;
  }

  private hasReconnectTimer(sessionId: string, userId: string): boolean {
    return this.reconnectTimers.has(this.reconnectKey(sessionId, userId));
  }

  private clearReconnectTimer(sessionId: string, userId: string): void {
    const key = this.reconnectKey(sessionId, userId);
    const t = this.reconnectTimers.get(key);
    if (t) clearTimeout(t);
    this.reconnectTimers.delete(key);
  }

  private armStaleTimer(sessionId: string): void {
    this.clearStaleTimer(sessionId);
    const timer = setTimeout(() => {
      this.staleTimers.delete(sessionId);
      const s = this.sessions.get(sessionId);
      if (!s || s.state === "ended") return;
      if (Date.now() - s.updatedAt >= STALE_SESSION_MS) this.endSession(sessionId, "timeout");
    }, STALE_SESSION_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.staleTimers.set(sessionId, timer);
  }

  private clearStaleTimer(sessionId: string): void {
    const t = this.staleTimers.get(sessionId);
    if (t) clearTimeout(t);
    this.staleTimers.delete(sessionId);
  }
}
