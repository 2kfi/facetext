import { createHash, createHmac } from "node:crypto";
import type { HeadResult, PresignedDownload, PresignedUpload, StorageAdapter } from "./types.ts";

export interface S3AdapterOptions {
  endpoint: string; // e.g. https://s3.region.amazonaws.com or http://localhost:9000
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  forcePathStyle?: boolean;
  presignTtlSeconds?: number;
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: string | Uint8Array, data: string): Uint8Array {
  return new Uint8Array(createHmac("sha256", key).update(data).digest());
}

function hmacHex(key: string | Uint8Array, data: string): string {
  return createHmac("sha256", key).update(data).digest("hex");
}

function encodeRfc3986(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodePath(path: string): string {
  // Encode each segment but preserve '/'
  return path
    .split("/")
    .map((seg) => encodeRfc3986(seg))
    .join("/");
}

function yyyymmdd(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function amzDate(d: Date): string {
  return d.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

export function deriveSigningKey(secretAccessKey: string, dateStamp: string, region: string, service: string): Uint8Array {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

export interface CanonicalRequest {
  method: string;
  canonicalUri: string;
  canonicalQueryString: string;
  canonicalHeaders: string;
  signedHeaders: string;
  payloadHash: string;
  canonicalRequest: string;
}

export function buildCanonicalRequest(input: {
  method: string;
  uri: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  payloadHash: string;
}): CanonicalRequest {
  const method = input.method.toUpperCase();
  const canonicalUri = encodePath(input.uri);
  const canonicalQueryString = Object.keys(input.query)
    .sort()
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(input.query[k] ?? "")}`)
    .join("&");

  const headerEntries = Object.entries(input.headers)
    .map(([k, v]) => [k.toLowerCase().trim(), String(v).trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const canonicalHeaders = headerEntries.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = headerEntries.map(([k]) => k).join(";");
  const canonicalRequest = [method, canonicalUri, canonicalQueryString, canonicalHeaders, signedHeaders, input.payloadHash].join("\n");
  return { method, canonicalUri, canonicalQueryString, canonicalHeaders, signedHeaders, payloadHash: input.payloadHash, canonicalRequest };
}

function buildStringToSign(amzdate: string, scope: string, canonicalRequest: string): string {
  return ["AWS4-HMAC-SHA256", amzdate, scope, sha256Hex(canonicalRequest)].join("\n");
}

function assertSafeKey(storageKey: string): void {
  // Restrict to safe chars so URL encoding/canonicalization is unambiguous.
  if (!storageKey || storageKey.includes("..") || storageKey.startsWith("/") || !/^[A-Za-z0-9._/-]+$/.test(storageKey)) {
    throw new Error("invalid storage key");
  }
}

function encodeStorageKey(key: string): string {
  return key
    .split("/")
    .map((seg) => encodeRfc3986(seg))
    .join("/");
}

export class S3StorageAdapter implements StorageAdapter {
  readonly kind = "s3" as const;
  private readonly endpoint: URL;
  private readonly bucket: string;
  private readonly region: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly sessionToken: string | undefined;
  private readonly forcePathStyle: boolean;
  private readonly ttl: number;

  constructor(opts: S3AdapterOptions) {
    this.endpoint = new URL(opts.endpoint);
    this.bucket = opts.bucket;
    this.region = opts.region;
    this.accessKeyId = opts.accessKeyId;
    this.secretAccessKey = opts.secretAccessKey;
    this.sessionToken = opts.sessionToken;
    this.forcePathStyle = opts.forcePathStyle ?? true;
    this.ttl = opts.presignTtlSeconds ?? 900;
  }

  static fromEnv(): S3StorageAdapter {
    const endpoint = process.env.S3_ENDPOINT;
    const bucket = process.env.S3_BUCKET;
    const region = process.env.S3_REGION ?? "us-east-1";
    const accessKeyId = process.env.S3_ACCESS_KEY_ID;
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      throw new Error("S3 adapter requires S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY");
    }
    const sessionToken = process.env.S3_SESSION_TOKEN;
    const forcePathStyle = (process.env.S3_FORCE_PATH_STYLE ?? "true").toLowerCase() !== "false";
    const ttl = Number(process.env.S3_PRESIGN_TTL_SECONDS ?? "900");
    return new S3StorageAdapter({ endpoint, bucket, region, accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}), forcePathStyle, presignTtlSeconds: Number.isFinite(ttl) ? ttl : 900 });
  }

  private objectUrl(storageKey: string): URL {
    assertSafeKey(storageKey);
    const url = new URL(this.endpoint.toString());
    const basePath = url.pathname.replace(/\/$/, "");
    // Keys are restricted to safe chars (assertSafeKey) so raw path is unambiguous.
    if (this.forcePathStyle) {
      url.pathname = `${basePath}/${this.bucket}/${storageKey}`;
    } else {
      url.hostname = `${this.bucket}.${url.hostname}`;
      url.pathname = `${basePath}/${storageKey}`;
    }
    return url;
  }

  private signHeaders(url: URL, method: string, payloadHash: string, extraHeaders?: Record<string, string>): Record<string, string> {
    const now = new Date();
    const dateStamp = yyyymmdd(now);
    const amzdate = amzDate(now);
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const headers: Record<string, string> = {
      host: url.host,
      "x-amz-date": amzdate,
      "x-amz-content-sha256": payloadHash,
      ...(extraHeaders ?? {}),
    };
    if (this.sessionToken) headers["x-amz-security-token"] = this.sessionToken;

    const query: Record<string, string> = {};
    url.searchParams.forEach((v, k) => {
      query[k] = v;
    });
    const canonical = buildCanonicalRequest({ method, uri: url.pathname || "/", query, headers, payloadHash });
    const sts = buildStringToSign(amzdate, scope, canonical.canonicalRequest);
    const signingKey = deriveSigningKey(this.secretAccessKey, dateStamp, this.region, "s3");
    const signature = hmacHex(signingKey, sts);
    const authorization =
      `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, SignedHeaders=${canonical.signedHeaders}, Signature=${signature}`;
    return { ...headers, authorization };
  }

  async presignPut(storageKey: string, contentType: string, _sizeBytes: number): Promise<PresignedUpload> {
    const url = this.objectUrl(storageKey);
    const now = new Date();
    const dateStamp = yyyymmdd(now);
    const amzdate = amzDate(now);
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const expires = Math.max(1, Math.min(this.ttl, 7 * 24 * 3600));

    const query: Record<string, string> = {
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": `${this.accessKeyId}/${scope}`,
      "X-Amz-Date": amzdate,
      "X-Amz-Expires": String(expires),
      "X-Amz-SignedHeaders": "content-type;host",
      // UNSIGNED-PAYLOAD avoids requiring the client to hash body for presigned PUT.
      // Caller must not send x-amz-content-sha256 unless signed; we sign content-type+host only.
    };
    if (this.sessionToken) query["X-Amz-Security-Token"] = this.sessionToken;

    const headers = { host: url.host, "content-type": contentType };
    const canonical = buildCanonicalRequest({ method: "PUT", uri: url.pathname || "/", query, headers, payloadHash: "UNSIGNED-PAYLOAD" });
    const sts = buildStringToSign(amzdate, scope, canonical.canonicalRequest);
    const signingKey = deriveSigningKey(this.secretAccessKey, dateStamp, this.region, "s3");
    const signature = hmacHex(signingKey, sts);
    url.search = new URLSearchParams({ ...query, "X-Amz-Signature": signature }).toString();

    return { url: url.toString(), method: "PUT", headers: { "content-type": contentType }, expiresAt: new Date(now.getTime() + expires * 1000).toISOString() };
  }

  async presignGet(storageKey: string, downloadName?: string): Promise<PresignedDownload> {
    const url = this.objectUrl(storageKey);
    if (downloadName) {
      // force download filename
      const safe = downloadName.replace(/[\r\n"\\]/g, "_").slice(0, 200);
      url.searchParams.set("response-content-disposition", `attachment; filename="${safe}"`);
    }
    const now = new Date();
    const dateStamp = yyyymmdd(now);
    const amzdate = amzDate(now);
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const expires = Math.max(1, Math.min(this.ttl, 7 * 24 * 3600));

    const query: Record<string, string> = {};
    url.searchParams.forEach((v, k) => {
      query[k] = v;
    });
    query["X-Amz-Algorithm"] = "AWS4-HMAC-SHA256";
    query["X-Amz-Credential"] = `${this.accessKeyId}/${scope}`;
    query["X-Amz-Date"] = amzdate;
    query["X-Amz-Expires"] = String(expires);
    query["X-Amz-SignedHeaders"] = "host";
    if (this.sessionToken) query["X-Amz-Security-Token"] = this.sessionToken;

    const headers = { host: url.host };
    const canonical = buildCanonicalRequest({ method: "GET", uri: url.pathname || "/", query, headers, payloadHash: "UNSIGNED-PAYLOAD" });
    const sts = buildStringToSign(amzdate, scope, canonical.canonicalRequest);
    const signingKey = deriveSigningKey(this.secretAccessKey, dateStamp, this.region, "s3");
    const signature = hmacHex(signingKey, sts);

    url.search = new URLSearchParams({ ...query, "X-Amz-Signature": signature }).toString();
    return { url: url.toString(), method: "GET", expiresAt: new Date(now.getTime() + expires * 1000).toISOString() };
  }

  async put(storageKey: string, body: Uint8Array, contentType: string): Promise<void> {
    const url = this.objectUrl(storageKey);
    const payloadHash = sha256Hex(body);
    const headers = this.signHeaders(url, "PUT", payloadHash, { "content-type": contentType, "content-length": String(body.byteLength) });
    const res = await fetch(url, { method: "PUT", headers, body: Buffer.from(body) });
    if (!res.ok) throw new Error(`s3 put failed (${res.status})`);
  }

  async head(storageKey: string): Promise<HeadResult> {
    const url = this.objectUrl(storageKey);
    const headers = this.signHeaders(url, "HEAD", sha256Hex(""));
    const res = await fetch(url, { method: "HEAD", headers });
    if (res.status === 404) return { exists: false };
    if (!res.ok) throw new Error(`s3 head failed (${res.status})`);
    const len = res.headers.get("content-length");
    const ct = res.headers.get("content-type") ?? undefined;
    return { exists: true, ...(len ? { sizeBytes: Number(len) } : {}), ...(ct ? { contentType: ct } : {}) };
  }

  async delete(storageKey: string): Promise<void> {
    const url = this.objectUrl(storageKey);
    const headers = this.signHeaders(url, "DELETE", sha256Hex(""));
    const res = await fetch(url, { method: "DELETE", headers });
    // S3 returns 204; some compat layers return 404 for missing - treat as deleted.
    if (res.status === 404 || res.status === 204 || res.ok) return;
    throw new Error(`s3 delete failed (${res.status})`);
  }

  async readPrefix(storageKey: string, maxBytes: number): Promise<Uint8Array | null> {
    const url = this.objectUrl(storageKey);
    const n = Math.max(0, Math.min(maxBytes, 1024 * 1024));
    const headers = this.signHeaders(url, "GET", sha256Hex(""), { range: `bytes=0-${Math.max(0, n - 1)}` });
    const res = await fetch(url, { method: "GET", headers });
    if (res.status === 404) return null;
    if (!res.ok && res.status !== 206) throw new Error(`s3 read failed (${res.status})`);
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab);
  }
}
