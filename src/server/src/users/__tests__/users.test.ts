import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";

import { openSqlite } from "../../db/adapters/sqlite.ts";
import { migrate } from "../../db/migrate.ts";
import { handleAuthSignup } from "../../http/auth.ts";
import { handleUsers } from "../../http/users.ts";
import { sendError } from "../../auth/http.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../../../migrations");

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-users-"));
  const dbPath = path.join(tmp, "test.sqlite");
  const db = openSqlite(dbPath);
  await migrate(db, migrationsDir);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/auth/signup") return await handleAuthSignup(req, res, db);
      if (await handleUsers(req, res, db, url)) return;
      sendError(res, 404, { code: "not_found", message: "Not found." });
    } catch {
      if (!res.headersSent) sendError(res, 500, { code: "internal_error", message: "Internal server error." });
      else res.end();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no addr");
  return {
    base: `http://127.0.0.1:${addr.port}`,
    db,
    async close() {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      await db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

async function req(base: string, p: string, token?: string): Promise<{ status: number; json: any }> {
  const res = await fetch(base + p, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function signup(base: string, username: string) {
  const res = await fetch(base + "/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: "password123" }),
  });
  assert.equal(res.status, 201, `signup ${username}`);
  return (await res.json()) as { user: any; token: string };
}

const DTO_KEYS = ["avatarUrl", "createdAt", "id", "updatedAt", "username"];

test("users: get by id / search, auth required, no sensitive fields", async () => {
  const s = await startServer();
  try {
    const alice = await signup(s.base, "Alice");
    const carol = await signup(s.base, "CarolDanvers");
    const token = alice.token;

    // own + other user, DTO shape only
    for (const target of [alice.user, carol.user]) {
      const r = await req(s.base, `/users/${target.id}`, token);
      assert.equal(r.status, 200);
      assert.deepEqual(Object.keys(r.json.user).sort(), DTO_KEYS);
      assert.ok(!("password_hash" in r.json.user) && !("passwordHash" in r.json.user));
      assert.ok(!("token" in r.json.user));
      assert.ok(!JSON.stringify(r.json).includes("scrypt$"));
    }

    // unknown id -> 404
    const missing = await req(s.base, `/users/00000000-0000-4000-8000-000000000000`, token);
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error.code, "not_found");

    // unauth -> 401 on both endpoints
    assert.equal((await req(s.base, `/users/${alice.user.id}`)).status, 401);
    assert.equal((await req(s.base, `/users/search?username=car`)).status, 401);

    // search: case-insensitive prefix
    const found = await req(s.base, `/users/search?username=carol`, token);
    assert.equal(found.status, 200);
    assert.deepEqual(found.json.items.map((u: any) => u.username), ["CarolDanvers"]);
    const upper = await req(s.base, `/users/search?username=CAROL`, token);
    assert.deepEqual(upper.json.items.map((u: any) => u.username), ["CarolDanvers"]);
    for (const u of found.json.items) assert.deepEqual(Object.keys(u).sort(), DTO_KEYS);

    // non-prefix and empty query -> []
    assert.deepEqual((await req(s.base, `/users/search?username=arol`, token)).json.items, []);
    assert.deepEqual((await req(s.base, `/users/search?username=`, token)).json.items, []);
    assert.deepEqual((await req(s.base, `/users/search`, token)).json.items, []);

    // LIKE wildcards in query are literal, not patterns
    assert.deepEqual((await req(s.base, `/users/search?username=%25`, token)).json.items, []);
    assert.deepEqual((await req(s.base, `/users/search?username=%5F`, token)).json.items, []);

    // limit: 12 users sharing a prefix -> at most 10 returned
    for (let i = 0; i < 12; i++) await signup(s.base, `limuser${String(i).padStart(2, "0")}`);
    const limited = await req(s.base, `/users/search?username=LIMUSER`, token);
    assert.equal(limited.json.items.length, 10);

    // note alias is NOT handled here (notes owns /users/:id/note)
    const fakeRes: any = {
      statusCode: 0,
      headersSent: false,
      setHeader() {},
      end() { this.ended = true; },
    };
    const handled = await handleUsers(
      { method: "GET", headers: {} } as any,
      fakeRes,
      s.db,
      new URL(`http://localhost/users/${alice.user.id}/note`),
    );
    assert.equal(handled, false);
    assert.ok(!fakeRes.ended);

    console.log("USERS_OK");
  } finally {
    await s.close();
  }
});
