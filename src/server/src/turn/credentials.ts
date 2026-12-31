import { createHmac, timingSafeEqual } from "node:crypto";
import type { IceServerConfig, RtcConfig } from "../../../shared/rtc-config.ts";

export const DEFAULT_TURN_CRED_TTL_SECONDS = 3600;
export const MIN_TURN_CRED_TTL_SECONDS = 60;
export const MAX_TURN_CRED_TTL_SECONDS = 86400;

export type TurnEnv = {
  sharedSecret: string;
  publicHost: string;
  stunPort: number;
  turnPort: number;
  turnsPort: number;
  ttlSeconds: number;
};

export type TurnCredential = {
  username: string;
  credential: string;
  expiresAtUnix: number;
  ttlSeconds: number;
};

export class TurnConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TurnConfigError";
  }
}

export function clampTtlSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TURN_CRED_TTL_SECONDS;
  const rounded = Math.floor(value);
  if (rounded < MIN_TURN_CRED_TTL_SECONDS) return MIN_TURN_CRED_TTL_SECONDS;
  if (rounded > MAX_TURN_CRED_TTL_SECONDS) return MAX_TURN_CRED_TTL_SECONDS;
  return rounded;
}

function readPort(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new TurnConfigError(`${name} must be an integer port (1-65535).`);
  }
  return n;
}

function readHost(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const raw = env[name];
  const value = (raw === undefined || raw === "") ? fallback : raw.trim();
  // Conservative: host / DNS label / IPv4 / bracketless IPv6-ish chars only; no spaces/control/URL chars.
  if (!value || value.length > 253 || !/^[A-Za-z0-9.\-:[\]]+$/.test(value)) {
    throw new TurnConfigError(`${name} is invalid.`);
  }
  return value;
}

export function readTurnEnv(env: NodeJS.ProcessEnv = process.env): TurnEnv {
  const sharedSecret = env.TURN_SHARED_SECRET;
  if (typeof sharedSecret !== "string" || sharedSecret.length < 16) {
    // Generic message; do not echo secret presence details beyond missing/invalid.
    throw new TurnConfigError("TURN server credentials are not configured.");
  }

  const ttlRaw = env.TURN_CRED_TTL_SECONDS;
  let ttlSeconds = DEFAULT_TURN_CRED_TTL_SECONDS;
  if (ttlRaw !== undefined && ttlRaw !== "") {
    const n = Number(ttlRaw);
    if (!Number.isFinite(n) || n <= 0) {
      throw new TurnConfigError("TURN_CRED_TTL_SECONDS is invalid.");
    }
    ttlSeconds = clampTtlSeconds(n);
  }

  return {
    sharedSecret,
    publicHost: readHost(env, "TURN_PUBLIC_HOST", "localhost"),
    stunPort: readPort(env, "TURN_STUN_PORT", 3478),
    turnPort: readPort(env, "TURN_TURN_PORT", 3478),
    turnsPort: readPort(env, "TURN_TURNS_PORT", 5349),
    ttlSeconds,
  };
}

/**
 * Coturn ephemeral credential scheme (use-auth-secret):
 *   username   = "<expiryUnix>:<userId>"
 *   credential = base64(HMAC-SHA1(sharedSecret, username))
 * The secret is NEVER returned/logged; only the derived credential is returned.
 */
export function issueTurnCredential(params: {
  userId: string;
  secret: string;
  ttlSeconds: number;
  nowMs?: number;
}): TurnCredential {
  const userId = params.userId;
  if (typeof userId !== "string" || userId.length === 0 || userId.length > 128 || /[\s:]/.test(userId)) {
    throw new TurnConfigError("Invalid user id for TURN credential.");
  }
  const ttlSeconds = clampTtlSeconds(params.ttlSeconds);
  const nowMs = params.nowMs ?? Date.now();
  const expiresAtUnix = Math.floor(nowMs / 1000) + ttlSeconds;
  const username = `${expiresAtUnix}:${userId}`;
  const credential = createHmac("sha1", params.secret).update(username).digest("base64");
  return { username, credential, expiresAtUnix, ttlSeconds };
}

export function buildRtcConfig(params: { userId: string; env?: NodeJS.ProcessEnv; nowMs?: number }): RtcConfig {
  const cfg = readTurnEnv(params.env ?? process.env);
  const issued = issueTurnCredential({
    userId: params.userId,
    secret: cfg.sharedSecret,
    ttlSeconds: cfg.ttlSeconds,
    ...(params.nowMs !== undefined ? { nowMs: params.nowMs } : {}),
  });
  const host = cfg.publicHost;

  const iceServers: IceServerConfig[] = [
    { urls: [`stun:${host}:${cfg.stunPort}`] },
    {
      urls: [`turn:${host}:${cfg.turnPort}?transport=udp`, `turn:${host}:${cfg.turnPort}?transport=tcp`],
      username: issued.username,
      credential: issued.credential,
    },
    {
      urls: [`turns:${host}:${cfg.turnsPort}?transport=tcp`],
      username: issued.username,
      credential: issued.credential,
    },
  ];

  return { iceServers, ttlSeconds: issued.ttlSeconds };
}

export type ParsedTurnUsername = {
  expiresAtUnix: number;
  userId: string;
};

export function parseTurnUsername(username: string): ParsedTurnUsername | null {
  if (typeof username !== "string" || username.length === 0 || username.length > 256) return null;
  const idx = username.indexOf(":");
  if (idx <= 0) return null;
  const tsPart = username.slice(0, idx);
  const userId = username.slice(idx + 1);
  if (!/^[0-9]+$/.test(tsPart)) return null;
  if (userId.length === 0 || userId.length > 128 || /[\s:]/.test(userId)) return null;
  const expiresAtUnix = Number(tsPart);
  if (!Number.isInteger(expiresAtUnix) || expiresAtUnix <= 0) return null;
  return { expiresAtUnix, userId };
}

export function verifyTurnCredential(params: {
  username: string;
  credential: string;
  secret: string;
  nowMs?: number;
}): boolean {
  const parsed = parseTurnUsername(params.username);
  if (!parsed) return false;
  const nowUnix = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (parsed.expiresAtUnix < nowUnix) return false;
  if (typeof params.credential !== "string" || params.credential.length === 0 || params.credential.length > 256) return false;
  const expected = createHmac("sha1", params.secret).update(params.username).digest("base64");
  const a = Buffer.from(params.credential);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
