import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  buildRtcConfig,
  clampTtlSeconds,
  DEFAULT_TURN_CRED_TTL_SECONDS,
  MAX_TURN_CRED_TTL_SECONDS,
  MIN_TURN_CRED_TTL_SECONDS,
  issueTurnCredential,
  parseTurnUsername,
  readTurnEnv,
  TurnConfigError,
  verifyTurnCredential,
} from "../credentials.ts";

test("issueTurnCredential matches Coturn REST HMAC-SHA1 scheme (known vector)", () => {
  const issued = issueTurnCredential({
    userId: "alice",
    secret: "secret",
    ttlSeconds: 3600,
    nowMs: 1_700_000_000_000,
  });
  assert.equal(issued.expiresAtUnix, 1_700_000_000 + 3600);
  assert.equal(issued.username, "1700003600:alice");
  // Known vector: base64(HMAC-SHA1("secret", "1700003600:alice"))
  const expected = createHmac("sha1", "secret").update("1700003600:alice").digest("base64");
  assert.equal(issued.credential, expected);
  // pinned value for the exact known vector (independent of reimplementation)
  assert.equal(createHmac("sha1", "secret").update("1700000000:alice").digest("base64"), "d8soP47RbdIKLDUOpnJPVQyq5Ts=");
});

test("verifyTurnCredential accepts valid credential and rejects wrong/expired/malformed", () => {
  const secret = "topsecret-topsecret";
  const issued = issueTurnCredential({ userId: "user-1", secret, ttlSeconds: 600, nowMs: 1_700_000_000_000 });
  assert.equal(verifyTurnCredential({ username: issued.username, credential: issued.credential, secret, nowMs: 1_700_000_100_000 }), true);

  // wrong secret
  assert.equal(verifyTurnCredential({ username: issued.username, credential: issued.credential, secret: "wrong-secret-0000000", nowMs: 1_700_000_100_000 }), false);
  // wrong credential
  assert.equal(verifyTurnCredential({ username: issued.username, credential: "AAAA", secret, nowMs: 1_700_000_100_000 }), false);
  // expired
  assert.equal(verifyTurnCredential({ username: issued.username, credential: issued.credential, secret, nowMs: (issued.expiresAtUnix + 1) * 1000 }), false);

  // malformed usernames
  assert.equal(parseTurnUsername(""), null);
  assert.equal(parseTurnUsername("not-a-ts:alice"), null);
  assert.equal(parseTurnUsername("1700000000:"), null);
  assert.equal(parseTurnUsername(":alice"), null);
  assert.equal(parseTurnUsername("1700000000:bad space"), null);
  assert.equal(parseTurnUsername("1700000000:has:colon"), null);
  assert.equal(parseTurnUsername("-1:alice"), null);
  assert.equal(verifyTurnCredential({ username: "garbage", credential: issued.credential, secret, nowMs: 1_700_000_100_000 }), false);
});

test("clampTtlSeconds clamps to sane bounds", () => {
  assert.equal(clampTtlSeconds(DEFAULT_TURN_CRED_TTL_SECONDS), 3600);
  assert.equal(clampTtlSeconds(1), MIN_TURN_CRED_TTL_SECONDS);
  assert.equal(clampTtlSeconds(999999), MAX_TURN_CRED_TTL_SECONDS);
  assert.equal(clampTtlSeconds(120), 120);
  assert.equal(clampTtlSeconds(Number.NaN), DEFAULT_TURN_CRED_TTL_SECONDS);
});

test("readTurnEnv fails closed when secret missing/too short", () => {
  assert.throws(() => readTurnEnv({}), (e: unknown) => e instanceof TurnConfigError && e.message === "TURN server credentials are not configured.");
  assert.throws(() => readTurnEnv({ TURN_SHARED_SECRET: "short" }), TurnConfigError);
  const ok = readTurnEnv({ TURN_SHARED_SECRET: "1234567890abcdef" });
  assert.equal(ok.sharedSecret, "1234567890abcdef");
  assert.equal(ok.publicHost, "localhost");
  assert.equal(ok.ttlSeconds, 3600);
});

test("buildRtcConfig returns stun + turn udp + turns tls with per-user creds and no secret leakage", () => {
  const cfg = buildRtcConfig({
    userId: "user-42",
    env: {
      TURN_SHARED_SECRET: "super-secret-shared-key",
      TURN_PUBLIC_HOST: "turn.example.test",
      TURN_STUN_PORT: "3478",
      TURN_TURN_PORT: "3478",
      TURN_TURNS_PORT: "5349",
      TURN_CRED_TTL_SECONDS: "600",
    },
    nowMs: 1_700_000_000_000,
  });

  assert.equal(cfg.ttlSeconds, 600);
  assert.equal(cfg.iceServers.length, 3);

  assert.deepEqual(cfg.iceServers[0], { urls: ["stun:turn.example.test:3478"] });

  const turn = cfg.iceServers[1]!;
  assert.deepEqual(turn.urls, ["turn:turn.example.test:3478?transport=udp", "turn:turn.example.test:3478?transport=tcp"]);
  assert.equal(turn.username, "1700000600:user-42");
  assert.equal(typeof turn.credential, "string");
  assert.ok(turn.credential!.length > 10);

  const turns = cfg.iceServers[2]!;
  assert.deepEqual(turns.urls, ["turns:turn.example.test:5349?transport=tcp"]);
  assert.equal(turns.username, turn.username);
  assert.equal(turns.credential, turn.credential);

  // The shared secret must not appear anywhere in the returned config.
  const serialized = JSON.stringify(cfg);
  assert.equal(serialized.includes("super-secret-shared-key"), false);
});
