import type { RtcConfig } from "../../rtc-config.ts";
import { LIVE_SESSION_MAX_PARTICIPANTS } from "../../live-session.ts";
import type { LiveSessionEndReason, LiveSessionState } from "../../live-session.ts";

export const rtcConfigFixture: RtcConfig = {
  iceServers: [
    { urls: ["stun:turn.example.com:3478"] },
    {
      urls: ["turn:turn.example.com:3478?transport=udp", "turns:turn.example.com:5349?transport=tcp"],
      username: "1704067200:user-aaaaaaaa",
      credential: "example-hmac-credential",
    },
  ],
  ttlSeconds: 3600,
};

export const liveSessionStatesFixture: readonly LiveSessionState[] = [
  "idle",
  "offered",
  "connecting",
  "live",
  "reconnecting",
  "ended",
];

export const liveSessionEndReasonsFixture: readonly LiveSessionEndReason[] = [
  "declined",
  "cancelled",
  "ended-by-user",
  "disconnected",
  "timeout",
  "error",
];

export const liveSessionCapFixture: 6 = LIVE_SESSION_MAX_PARTICIPANTS;
