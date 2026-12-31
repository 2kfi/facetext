/**
 * FaceText WebSocket protocol (Ticket 3).
 *
 * Transport: authenticated WS gateway (Ticket 8). Signaling is relayed only.
 * Live-session DataChannel is primary for ephemeral events; WS relay is fallback
 * ONLY for participants in an active live session.
 *
 * SECURITY / PRIVACY (enforceable rules):
 * - Ephemeral events (draft:update, draft:clear, reaction:live) are NEVER
 *   persisted to DB and NEVER written to logs/error reports/analytics.
 * - Signaling payloads (SDP/ICE) are relay-only; NEVER stored or logged.
 * - Drafts expire after ~4000ms without an update; clients drop stale seq.
 * - Stale/out-of-order draft updates (seq <= last seen for sender+session) are dropped.
 * - Only message:send produces a durable message (persisted by server as message:created).
 * - Video-only product: NO audio track negotiation, NO mic permission, NO audio events.
 *
 * IDs are UUID strings. Timestamps are ISO-8601 UTC strings.
 */
import type { LiveSessionEndReason } from "./live-session.ts";

export type WsEnvelope<TType extends string, TPayload> = {
  type: TType;
} & TPayload;

/** Ephemeral event type names. Use for guards/metrics that MUST NOT log payloads. */
export const EPHEMERAL_WS_EVENT_TYPES = [
  "draft:update",
  "draft:clear",
  "reaction:live",
] as const;

export type EphemeralWsEventType = (typeof EPHEMERAL_WS_EVENT_TYPES)[number];

/** Durable event type names that may cross persistence/audit boundaries by design. */
export const DURABLE_WS_EVENT_TYPES = ["message:send", "message:created"] as const;

export type DurableWsEventType = (typeof DURABLE_WS_EVENT_TYPES)[number];

// --- Presence ----------------------------------------------------------------

export type PresenceState = "online" | "offline";

export type PresenceUpdateEvent = WsEnvelope<
  "presence:update",
  {
    conversationId: string;
    userId: string;
    state: PresenceState;
    /** Server-observed time; ISO-8601 UTC. */
    at: string;
  }
>;

// --- Signaling (relay-only; SDP/ICE never stored/logged) ---------------------

export type RtcSdpType = "offer" | "answer";

export type SdpSignal = {
  type: RtcSdpType;
  sdp: string;
};

export type IceCandidateSignal = {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
};

type SignalBase = {
  conversationId: string;
  sessionId: string;
  fromUserId: string;
  /** Target participant; required for group mesh routing. */
  toUserId: string;
};

export type SignalOfferEvent = WsEnvelope<
  "signal:offer",
  SignalBase & {
    /** Relay-only. NEVER persist/log. */
    sdp: SdpSignal;
  }
>;

export type SignalAnswerEvent = WsEnvelope<
  "signal:answer",
  SignalBase & {
    /** Relay-only. NEVER persist/log. */
    sdp: SdpSignal;
  }
>;

export type SignalIceEvent = WsEnvelope<
  "signal:ice",
  SignalBase & {
    /** Relay-only. NEVER persist/log. */
    candidate: IceCandidateSignal;
  }
>;

export type SignalingWsEvent = SignalOfferEvent | SignalAnswerEvent | SignalIceEvent;

// --- Live session lifecycle --------------------------------------------------

type LiveSessionBase = {
  conversationId: string;
  sessionId: string;
  fromUserId: string;
};

export type LiveInviteEvent = WsEnvelope<
  "live:invite",
  LiveSessionBase & {
    /** Invited member user IDs (server validates membership/cap). */
    toUserIds: readonly string[];
  }
>;

export type LiveAcceptEvent = WsEnvelope<"live:accept", LiveSessionBase>;

export type LiveDeclineEvent = WsEnvelope<
  "live:decline",
  LiveSessionBase & {
    reason?: "declined" | "busy";
  }
>;

export type LiveEndEvent = WsEnvelope<
  "live:end",
  LiveSessionBase & {
    reason: LiveSessionEndReason;
  }
>;

export type LiveLifecycleWsEvent =
  | LiveInviteEvent
  | LiveAcceptEvent
  | LiveDeclineEvent
  | LiveEndEvent;

// --- Ephemeral drafts (NEVER persisted/logged) -------------------------------

/**
 * Live typing draft. Ephemeral: NEVER persisted, NEVER logged.
 * Expires after ~4000ms without a newer update for the same sender+session.
 * Receivers drop updates where seq <= last seen seq for that sender+session.
 */
export type DraftUpdateEvent = WsEnvelope<
  "draft:update",
  {
    conversationId: string;
    sessionId: string;
    senderId: string;
    /** Monotonic per sender within a live session. */
    seq: number;
    /** Ephemeral text content. NEVER persist/log. */
    text: string;
  }
>;

export type DraftClearReason = "sent" | "deleted" | "disconnected" | "session-ended";

/** Clears a sender's ghost draft. Ephemeral: NEVER persisted, NEVER logged. */
export type DraftClearEvent = WsEnvelope<
  "draft:clear",
  {
    conversationId: string;
    sessionId: string;
    senderId: string;
    reason: DraftClearReason;
  }
>;

// --- Reactions ---------------------------------------------------------------

/**
 * Reaction key for quick-reacts/persistent reactions. v1 server stores one
 * reaction per user per message (Ticket 22); custom emoji allowed on web.
 */
export type ReactionKey = string;

/** Default quick-react set (double-tap uses "❤"). */
export const QUICK_REACTION_KEYS = ["❤", "😂", "😮", "😢", "😡", "👍"] as const;

export type QuickReactionKey = (typeof QUICK_REACTION_KEYS)[number];

/** In-call floating reaction burst. Ephemeral: NEVER persisted, NEVER logged. */
export type ReactionLiveEvent = WsEnvelope<
  "reaction:live",
  {
    conversationId: string;
    sessionId: string;
    senderId: string;
    reaction: ReactionKey;
    /** Client-generated nonce for local dedupe/animation; not persisted. */
    nonce: string;
  }
>;

export type EphemeralWsEvent = DraftUpdateEvent | DraftClearEvent | ReactionLiveEvent;

// --- Durable messages --------------------------------------------------------

export type MessageSendKind = "text" | "media";

/**
 * Client -> server durable send command. Only this path creates a persistent message.
 * Server validates membership + media ownership/readiness, then persists once per
 * (senderId, clientMessageId) and broadcasts message:created.
 */
export type MessageSendEvent = WsEnvelope<
  "message:send",
  {
    conversationId: string;
    senderId: string;
    /** Idempotency key; unique per sender. Replays return the original message. */
    clientMessageId: string;
    kind: MessageSendKind;
    text?: string;
    /** Required when kind==="media"; must reference a ready, sender-owned asset. */
    mediaId?: string;
    replyToMessageId?: string;
  }
>;

/**
 * Server -> clients durable message broadcast after successful persistence.
 * Shape is intentionally minimal; REST/DTO layer (Ticket 2) owns full MessageDTO.
 */
export type MessageCreatedEvent = WsEnvelope<
  "message:created",
  {
    conversationId: string;
    message: {
      id: string;
      conversationId: string;
      senderId: string;
      clientMessageId: string;
      kind: MessageSendKind;
      text?: string;
      mediaId?: string;
      replyToMessageId?: string;
      createdAt: string;
    };
  }
>;

export type ReactionUpdatedEvent = WsEnvelope<
  "reaction:updated",
  {
    conversationId: string;
    messageId: string;
    userId: string;
    emoji: string | null;
    createdAt: string;
  }
>;

export type DurableMessageWsEvent = MessageSendEvent | MessageCreatedEvent;

// --- Union -------------------------------------------------------------------

export type WsEvent =
  | PresenceUpdateEvent
  | SignalingWsEvent
  | LiveLifecycleWsEvent
  | EphemeralWsEvent
  | DurableMessageWsEvent
  | ReactionUpdatedEvent;

export type WsEventType = WsEvent["type"];

/** Runtime guard for code paths that must never persist/log ephemeral payloads. */
export const isEphemeralWsEventType = (type: string): type is EphemeralWsEventType =>
  (EPHEMERAL_WS_EVENT_TYPES as readonly string[]).includes(type);
