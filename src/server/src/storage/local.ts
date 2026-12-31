import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import os from "node:os";
import type { Readable } from "node:stream";
import type { HeadResult, LocalFile, PresignedDownload, PresignedUpload, StorageAdapter } from "./types.ts";

export interface LocalAdapterOptions {
  dir: string;
  /** Base URL of this server, used to build local upload/download endpoint URLs. */
  publicBaseUrl?: string;
  /** Seconds until a presigned URL "expires" (advisory for local; enforced by handler). */
  presignTtlSeconds?: number;
}

function assertSafeKey(storageKey: string): void {
  if (!storageKey || storageKey.includes("..") || storageKey.startsWith("/") || storageKey.includes("\\")) {
    throw new Error("invalid storage key");
  }
}

function expiresAtIso(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

export class LocalStorageAdapter implements StorageAdapter {
  readonly kind = "local" as const;
  private readonly dir: string;
  private readonly baseUrl: string;
  private readonly ttl: number;

  constructor(opts: LocalAdapterOptions) {
    this.dir = path.resolve(opts.dir);
    this.baseUrl = (opts.publicBaseUrl ?? "").replace(/\/$/, "");
    this.ttl = opts.presignTtlSeconds ?? 900;
  }

  static fromEnv(): LocalStorageAdapter {
    const dir = process.env.MEDIA_LOCAL_DIR || path.join(os.tmpdir(), "facetext-media");
    const baseUrl = process.env.PUBLIC_BASE_URL ?? "";
    return new LocalStorageAdapter({ dir, publicBaseUrl: baseUrl });
  }

  private resolve(storageKey: string): string {
    assertSafeKey(storageKey);
    const full = path.resolve(this.dir, storageKey);
    const prefix = this.dir.endsWith(path.sep) ? this.dir : this.dir + path.sep;
    if (full !== this.dir && !full.startsWith(prefix)) throw new Error("invalid storage key");
    return full;
  }

  async put(storageKey: string, body: Uint8Array, _contentType: string): Promise<void> {
    const full = this.resolve(storageKey);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, body);
    await fs.rename(tmp, full);
  }

  async presignPut(storageKey: string, _contentType: string, _sizeBytes: number): Promise<PresignedUpload> {
    assertSafeKey(storageKey);
    // Local dev: the HTTP layer exposes an authenticated upload endpoint keyed by media id.
    // This URL is a fallback shape; the route factory prefers the media-id upload endpoint.
    return {
      url: `${this.baseUrl}/media/local-upload?key=${encodeURIComponent(storageKey)}`,
      method: "PUT",
      headers: {},
      expiresAt: expiresAtIso(this.ttl),
    };
  }

  async presignGet(storageKey: string, _downloadName?: string): Promise<PresignedDownload> {
    assertSafeKey(storageKey);
    return {
      url: `${this.baseUrl}/media/local-download?key=${encodeURIComponent(storageKey)}`,
      method: "GET",
      expiresAt: expiresAtIso(this.ttl),
    };
  }

  async delete(storageKey: string): Promise<void> {
    const full = this.resolve(storageKey);
    try {
      await fs.unlink(full);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
  }

  async head(storageKey: string): Promise<HeadResult> {
    const full = this.resolve(storageKey);
    try {
      const st = await fs.stat(full);
      if (!st.isFile()) return { exists: false };
      return { exists: true, sizeBytes: st.size };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { exists: false };
      throw e;
    }
  }

  async readLocal(storageKey: string): Promise<LocalFile | null> {
    const full = this.resolve(storageKey);
    try {
      const body = await fs.readFile(full);
      return { body: new Uint8Array(body), sizeBytes: body.byteLength };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  async readPrefix(storageKey: string, maxBytes: number): Promise<Uint8Array | null> {
    const full = this.resolve(storageKey);
    let fh;
    try {
      fh = await fs.open(full, "r");
      const buf = Buffer.alloc(Math.max(0, maxBytes));
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return new Uint8Array(buf.subarray(0, bytesRead));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    } finally {
      await fh?.close();
    }
  }

  async openReadStream(storageKey: string): Promise<Readable | null> {
    const full = this.resolve(storageKey);
    try {
      await fs.access(full);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    return createReadStream(full);
  }

  async putStream(storageKey: string, body: Readable, _contentType: string, maxBytes: number): Promise<number> {
    const full = this.resolve(storageKey);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.tmp-${process.pid}-${Date.now()}`;
    let size = 0;
    let tooLarge = false;
    try {
      await new Promise<void>((resolve, reject) => {
        const out = createWriteStream(tmp, { flags: "wx" });
        let settled = false;
        const finish = () => { if (!settled) { settled = true; resolve(); } };
        const fail = (e: Error) => {
          if (settled) return;
          settled = true;
          if (!body.destroyed) body.destroy();
          if (!out.destroyed) out.destroy();
          reject(e);
        };
        body.on("data", (chunk: Buffer | string) => {
          if (tooLarge || settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buf.length;
          if (size > maxBytes) {
            tooLarge = true;
            fail(Object.assign(new Error("Upload exceeds allowed size."), { code: "BODY_TOO_LARGE" }));
          }
        });
        body.on("error", (e) => { if (!out.destroyed) out.destroy(); fail(e as Error); });
        out.on("error", (e) => { if (!body.destroyed) body.destroy(); fail(e as Error); });
        out.on("finish", finish);
        body.pipe(out, { end: true });
      });
      await fs.rename(tmp, full);
      return size;
    } catch (e) {
      await fs.unlink(tmp).catch(() => {});
      if (tooLarge || (e as { code?: string })?.code === "BODY_TOO_LARGE") {
        const err = new Error("Upload exceeds allowed size.");
        (err as { code?: string }).code = "BODY_TOO_LARGE";
        throw err;
      }
      throw e;
    }
  }
}
