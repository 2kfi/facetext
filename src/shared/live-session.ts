/** Hard cap for full-mesh group live calls (Ticket 24). Server enforces; 7th join rejected. */
export const LIVE_SESSION_MAX_PARTICIPANTS = 6 as const;

/**
 * Live-session lifecycle (server-owned, in-memory registry — Ticket 8).
 * idle → offered → connecting → live → reconnecting → ended
 * - reconnecting has a ~30s grace window before ending.
 * - ended sessions are cleaned up; no lingering registry entries/timers.
 */
export type LiveSessionState =
  | "idle"
  | "offered"
  | "connecting"
  | "live"
  | "reconnecting"
  | "ended";

export type LiveSessionEndReason =
  | "declined"
  | "cancelled"
  | "ended-by-user"
  | "disconnected"
  | "timeout"
  | "error";

/** Minimal session identity shared across signaling/lifecycle/ephemeral events. */
export type LiveSessionRef = {
  conversationId: string;
  sessionId: string;
};
