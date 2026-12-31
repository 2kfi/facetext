import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";

import { openSqlite } from "../../db/adapters/sqlite.ts";
import { migrate } from "../../db/migrate.ts";
import { createUser } from "../../db/repos/users.ts";
import { createSession } from "../../db/repos/sessions.ts";
import { generateToken, hashToken, sessionExpiry } from "../../auth/token.ts";
import { sendError } from "../../auth/http.ts";
import { createRtcConfigHandler } from "../../http/rtc.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../../../migrations");

type Db = ReturnType<typeof openSqlite>;

async function seedUser(db: Db, username: string) {
  const user = await createUser(db, { username, password_hash: "hash-not-used" });
  const token = generateToken();
  await createSession(db, { user_id: user.id, token_hash: hashToken(token), expires_at: sessionExpiry() });
  return { user, token };
}

function captureConsole() {
  const logs: string[] = [];
  const errors: string[] = [];
  const warns: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(" ")); };
  console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(" ")); };
  return {
    logs, errors, warns,
    restore() {
      console.log = orig.log;
      console.error = orig.error;
      console.warn = orig.warn;
    },
    all() { return [...logs, ...errors, ...warns].join("\n"); },
  };
}

async function startServer(env: NodeJS.ProcessEnv) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-rtc-"));
  const db = openSqlite(path.join(tmp, "test.sqlite"));
  await migrate(db, migrationsDir);
  const alice = await seedUser(db, "alice");
  const handleRtcConfig = createRtcConfigHandler(db, env);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/rtc/config") return await handleRtcConfig(req, res);
      sendError(res, 404, { code: "not_found", message: "Not found." });
    } catch {
      if (!res.headersSent) sendError(res, 500, { code: "internal_error", message: "Internal server error." });
      else res.end();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no addr");
  const base = `http://127.0.0.1:${addr.port}`;
  return {
    base,
    alice,
    async close() {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      await db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

async function req(base: string, token?: string): Promise<{ status: number; json: any; headers: Record<string, string> }> {
  const headers: Record<string, string> = {};
  if (token) headers["authorization"] = `Bearer ${token}`;
  const res = await fetch(`${base}/rtc/config`, { method: "GET", headers });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, headers: Object.fromEntries(res.headers.entries()) };
}

test("GET /rtc/config: unauth 401, authed 200 shape matches RtcConfig, no credentials in logs", async () => {
  const secret = "test-shared-secret-1234567890";
  const env: NodeJS.ProcessEnv = {
    TURN_SHARED_SECRET: secret,
    TURN_PUBLIC_HOST: "turn.example.test",
    TURN_CRED_TTL_SECONDS: "900",
  };
  const s = await startServer(env);
  const cap = captureConsole();
  try {
    // unauth
    const noAuth = await req(s.base);
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.json.error.code, "unauthorized");

    // bad token
    const bad = await req(s.base, "not-a-valid-token-at-all-xxxxxxxxxxxxxxxx");
    assert.equal(bad.status, 401);

    // authed
    const ok = await req(s.base, s.alice.token);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers["cache-control"], "no-store");
    assert.equal(ok.json.ttlSeconds, 900);
    assert.ok(Array.isArray(ok.json.iceServers));
    assert.equal(ok.json.iceServers.length, 3);

    const [stun, turn, turns] = ok.json.iceServers;
    assert.deepEqual(stun.urls, ["stun:turn.example.test:3478"]);
    assert.equal(stun.username, undefined);
    assert.equal(stun.credential, undefined);

    assert.ok(Array.isArray(turn.urls));
    assert.ok(turn.urls.some((u: string) => u.startsWith("turn:turn.example.test:3478?transport=udp")));
    assert.equal(typeof turn.username, "string");
    assert.match(turn.username, /^\d+:[0-9a-f-]{36}$/);
    assert.equal(turn.username.endsWith(`:${s.alice.user.id}`), true);
    assert.equal(typeof turn.credential, "string");
    assert.ok(turn.credential.length > 10);

    assert.deepEqual(turns.urls, ["turns:turn.example.test:5349?transport=tcp"]);
    assert.equal(turns.username, turn.username);
    assert.equal(turns.credential, turn.credential);

    // Secret must never appear in response.
    const serialized = JSON.stringify(ok.json);
    assert.equal(serialized.includes(secret), false);

    // Credentials/secret must not be logged.
    const allLogs = cap.all();
    assert.equal(allLogs.includes(secret), false);
    assert.equal(allLogs.includes(turn.credential), false);
    assert.equal(allLogs.includes(turn.username), false);
  } finally {
    cap.restore();
    await s.close();
  }
});

test("GET /rtc/config: missing secret env => 500 fail-closed generic error (no secret leakage)", async () => {
  const s = await startServer({}); // no TURN_SHARED_SECRET
  const cap = captureConsole();
  try {
    const res = await req(s.base, s.alice.token);
    assert.equal(res.status, 500);
    assert.deepEqual(res.json, { error: { code: "internal_error", message: "RTC configuration is unavailable." } });
    const allLogs = cap.all();
    // No secret-ish leakage; also no stack/details dumped by our handler.
    assert.equal(allLogs.includes("TURN_SHARED_SECRET"), false);
    assert.equal(allLogs.toLowerCase().includes("secret"), false);
  } finally {
    cap.restore();
    await s.close();
  }
});
