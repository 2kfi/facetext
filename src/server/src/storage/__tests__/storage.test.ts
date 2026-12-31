import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LocalStorageAdapter } from "../local.ts";
import { S3StorageAdapter, buildCanonicalRequest, deriveSigningKey } from "../s3.ts";

test("LocalStorageAdapter put/head/readPrefix/readLocal/delete round trip", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-media-"));
  try {
    const storage = new LocalStorageAdapter({ dir, publicBaseUrl: "http://localhost:3000" });
    const key = "m/11111111-1111-4111-8111-111111111111/abcd1234";
    const body = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 4, 5]);

    assert.deepEqual(await storage.head(key), { exists: false });
    assert.equal(await storage.readLocal(key), null);

    await storage.put(key, body, "image/png");
    const head = await storage.head(key);
    assert.equal(head.exists, true);
    assert.equal(head.sizeBytes, body.length);

    const prefix = await storage.readPrefix(key, 4);
    assert.deepEqual(Array.from(prefix ?? []), [0x89, 0x50, 0x4e, 0x47]);

    const local = await storage.readLocal(key);
    assert.ok(local);
    assert.deepEqual(Array.from(local.body), Array.from(body));

    const put = await storage.presignPut(key, "image/png", body.length);
    assert.equal(put.method, "PUT");
    assert.ok(put.url.includes("/media/local-upload?key="));
    assert.ok(Date.parse(put.expiresAt) > Date.now());

    const got = await storage.presignGet(key);
    assert.equal(got.method, "GET");
    assert.ok(got.url.includes("/media/local-download?key="));

    await storage.delete(key);
    assert.deepEqual(await storage.head(key), { exists: false });
    await storage.delete(key); // idempotent
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("LocalStorageAdapter rejects path traversal keys", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facetext-media-"));
  try {
    const storage = new LocalStorageAdapter({ dir });
    await assert.rejects(() => storage.put("../escape", new Uint8Array([1]), "image/png"));
    await assert.rejects(() => storage.head("/abs"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("S3 SigV4 canonical request shape (AWS example-like)", () => {
  // Reference shape: canonical request joins method/uri/query/headers/signedHeaders/payloadHash with newlines.
  const canonical = buildCanonicalRequest({
    method: "GET",
    uri: "/test-bucket/m/abc/def.png",
    query: {
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": "AKIDEXAMPLE/20200101/us-east-1/s3/aws4_request",
      "X-Amz-Date": "20200101T000000Z",
      "X-Amz-Expires": "900",
      "X-Amz-SignedHeaders": "host",
    },
    headers: { host: "s3.us-east-1.amazonaws.com" },
    payloadHash: "UNSIGNED-PAYLOAD",
  });

  assert.equal(canonical.method, "GET");
  assert.equal(canonical.canonicalUri, "/test-bucket/m/abc/def.png");
  assert.ok(canonical.canonicalQueryString.includes("X-Amz-Algorithm=AWS4-HMAC-SHA256"));
  assert.ok(canonical.canonicalQueryString.includes("X-Amz-Credential=AKIDEXAMPLE%2F20200101%2Fus-east-1%2Fs3%2Faws4_request"));
  assert.ok(canonical.canonicalQueryString.includes("X-Amz-Expires=900"));
  assert.equal(canonical.canonicalHeaders, "host:s3.us-east-1.amazonaws.com\n");
  assert.equal(canonical.signedHeaders, "host");
  assert.equal(canonical.payloadHash, "UNSIGNED-PAYLOAD");
  const lines = canonical.canonicalRequest.split("\n");
  assert.equal(lines[0], "GET");
  assert.equal(lines[1], "/test-bucket/m/abc/def.png");
  // canonicalHeaders ends with \n and join adds another \n before signedHeaders => blank line (per SigV4 spec)
  assert.equal(lines[3], "host:s3.us-east-1.amazonaws.com");
  assert.equal(lines[4], "");
  assert.equal(lines[5], "host");
  assert.equal(lines[6], "UNSIGNED-PAYLOAD");
});

test("S3 presignPut/presignGet produce signed URLs (offline, no network)", async () => {
  const storage = new S3StorageAdapter({
    endpoint: "https://s3.us-east-1.amazonaws.com",
    bucket: "test-bucket",
    region: "us-east-1",
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    forcePathStyle: true,
    presignTtlSeconds: 900,
  });

  const put = await storage.presignPut("m/11111111-1111-4111-8111-111111111111/abcd", "image/png", 123);
  assert.equal(put.method, "PUT");
  assert.deepEqual(put.headers, { "content-type": "image/png" });
  const putUrl = new URL(put.url);
  assert.equal(putUrl.hostname, "s3.us-east-1.amazonaws.com");
  assert.equal(putUrl.pathname, "/test-bucket/m/11111111-1111-4111-8111-111111111111/abcd");
  assert.equal(putUrl.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
  assert.equal(putUrl.searchParams.get("X-Amz-Expires"), "900");
  assert.equal(putUrl.searchParams.get("X-Amz-SignedHeaders"), "content-type;host");
  assert.ok(putUrl.searchParams.get("X-Amz-Signature")?.match(/^[0-9a-f]{64}$/));
  assert.ok(putUrl.searchParams.get("X-Amz-Credential")?.includes("AKIDEXAMPLE/"));
  assert.ok(Date.parse(put.expiresAt) > Date.now());

  const got = await storage.presignGet("m/11111111-1111-4111-8111-111111111111/abcd", "photo.png");
  assert.equal(got.method, "GET");
  const getUrl = new URL(got.url);
  assert.equal(getUrl.pathname, "/test-bucket/m/11111111-1111-4111-8111-111111111111/abcd");
  assert.equal(getUrl.searchParams.get("X-Amz-SignedHeaders"), "host");
  assert.ok(getUrl.searchParams.get("X-Amz-Signature")?.match(/^[0-9a-f]{64}$/));
  assert.equal(getUrl.searchParams.get("response-content-disposition"), 'attachment; filename="photo.png"');

  // Signature must change when key changes.
  const got2 = await storage.presignGet("m/11111111-1111-4111-8111-111111111111/other");
  assert.notEqual(new URL(got2.url).searchParams.get("X-Amz-Signature"), getUrl.searchParams.get("X-Amz-Signature"));
});

test("S3 signing key derivation is deterministic", () => {
  const k1 = deriveSigningKey("secret", "20200101", "us-east-1", "s3");
  const k2 = deriveSigningKey("secret", "20200101", "us-east-1", "s3");
  assert.deepEqual(Array.from(k1), Array.from(k2));
  assert.equal(k1.length, 32);
});
