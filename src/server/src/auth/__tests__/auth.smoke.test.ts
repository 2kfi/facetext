import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";

import { openSqlite } from "../../db/adapters/sqlite.ts";
import { migrate } from "../../db/migrate.ts";
import { createSession } from "../../db/repos/sessions.ts";
import { handleAuthLogin, handleAuthLogout, handleAuthSignup } from "../../http/auth.ts";
import { handleMe } from "../../http/me.ts";
import { sendError } from "../http.ts";
import { hashToken } from "../token.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../../../migrations");

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-auth-"));
  const dbPath = path.join(tmp, "test.sqlite");
  const db = openSqlite(dbPath);
  await migrate(db, migrationsDir);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const p = url.pathname;
      if (p === "/auth/signup") return await handleAuthSignup(req, res, db);
      if (p === "/auth/login") return await handleAuthLogin(req, res, db);
      if (p === "/auth/logout") return await handleAuthLogout(req, res, db);
      if (p === "/me") return await handleMe(req, res, db);
      sendError(res, 404, { code: "not_found", message: "Not found." });
    } catch (e) {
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
    db,
    async close() {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      await db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

async function req(
  base: string,
  method: string,
  p: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; json: any; headers: http.IncomingHttpHeaders }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers["authorization"] = `Bearer ${token}`;
  const init: RequestInit = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await fetch(`${base}${p}`, init);
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, headers: Object.fromEntries(res.headers.entries()) };
}

test("auth smoke: signup -> login -> /me -> PATCH /me -> wrong password rejected -> expired/revoked token rejected", async () => {
  const s = await startServer();
  try {
    // signup
    const signup = await req(s.base, "POST", "/auth/signup", { username: "alice", password: "password123" });
    assert.equal(signup.status, 201);
    assert.equal(signup.json.user.username, "alice");
    assert.equal(signup.json.user.avatarUrl, null);
    assert.match(signup.json.user.id, /^[0-9a-f-]{36}$/);
    assert.equal(typeof signup.json.token, "string");
    assert.ok(signup.json.token.length >= 20);
    assert.equal(typeof signup.json.expiresAt, "string");
    assert.ok(!("password_hash" in signup.json.user));
    assert.ok(!("passwordHash" in signup.json.user));
    const token1 = signup.json.token as string;

    // login
    const login = await req(s.base, "POST", "/auth/login", { username: "alice", password: "password123" });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.id, signup.json.user.id);
    assert.equal(typeof login.json.token, "string");
    assert.notEqual(login.json.token, token1); // fresh token
    const token2 = login.json.token as string;

    // GET /me
    const me = await req(s.base, "GET", "/me", undefined, token2);
    assert.equal(me.status, 200);
    assert.equal(me.json.user.username, "alice");
    assert.equal(me.json.user.id, signup.json.user.id);
    assert.equal(me.json.user.avatarUrl, null);

    // PATCH /me (avatar reference field) - invalid/non-owned id is rejected
    const badPatch = await req(s.base, "PATCH", "/me", { avatarMediaId: "media_123" }, token2);
    assert.equal(badPatch.status, 400);

    // PATCH /me clear avatar (null) succeeds
    const patch = await req(s.base, "PATCH", "/me", { avatarMediaId: null }, token2);
    assert.equal(patch.status, 200);
    assert.equal(patch.json.user.avatarUrl, null);
    assert.equal(patch.json.user.id, signup.json.user.id);

    // GET /me reflects patch
    const me2 = await req(s.base, "GET", "/me", undefined, token2);
    assert.equal(me2.status, 200);
    assert.equal(me2.json.user.avatarUrl, null);

    // wrong password rejected
    const bad = await req(s.base, "POST", "/auth/login", { username: "alice", password: "wrong-password" });
    assert.equal(bad.status, 401);
    assert.equal(bad.json.error.code, "invalid_credentials");
    assert.ok(!JSON.stringify(bad.json).toLowerCase().includes("password_hash"));
    assert.ok(!("token" in (bad.json || {})));

    // unknown user rejected (same generic error)
    const nouser = await req(s.base, "POST", "/auth/login", { username: "nobody", password: "password123" });
    assert.equal(nouser.status, 401);
    assert.equal(nouser.json.error.code, "invalid_credentials");

    // revoked token rejected (logout)
    const logout = await req(s.base, "POST", "/auth/logout", undefined, token2);
    assert.equal(logout.status, 204);
    const meAfterLogout = await req(s.base, "GET", "/me", undefined, token2);
    assert.equal(meAfterLogout.status, 401);
    assert.equal(meAfterLogout.json.error.code, "unauthorized");

    // expired token rejected
    const expiredToken = "expiredtokentest_expiredtokentest_1234567890";
    await createSession(s.db, {
      user_id: signup.json.user.id,
      token_hash: hashToken(expiredToken),
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    const meExpired = await req(s.base, "GET", "/me", undefined, expiredToken);
    assert.equal(meExpired.status, 401);
    assert.equal(meExpired.json.error.code, "unauthorized");

    // malformed / missing auth rejected
    const noAuth = await req(s.base, "GET", "/me");
    assert.equal(noAuth.status, 401);
    const badAuth = await req(s.base, "GET", "/me", undefined, "not-a-real-token-value-at-all");
    assert.equal(badAuth.status, 401);

    console.log("SMOKE_OK");
  } finally {
    await s.close();
  }
});
