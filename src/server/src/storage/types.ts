export interface PutResult {
  storageKey: string;
}

export interface HeadResult {
  exists: boolean;
  sizeBytes?: number;
  contentType?: string;
}

export interface PresignedUpload {
  url: string;
  method: "PUT";
  headers?: Record<string, string>;
  expiresAt: string; // ISO-8601
}

export interface PresignedDownload {
  url: string;
  method: "GET";
  expiresAt: string; // ISO-8601
}

export interface LocalFile {
  body: Uint8Array;
  sizeBytes: number;
}

export interface StorageAdapter {
  readonly kind: "local" | "s3";
  put(storageKey: string, body: Uint8Array, contentType: string): Promise<void>;
  presignPut(storageKey: string, contentType: string, sizeBytes: number): Promise<PresignedUpload>;
  presignGet(storageKey: string, downloadName?: string): Promise<PresignedDownload>;
  delete(storageKey: string): Promise<void>;
  head(storageKey: string): Promise<HeadResult>;
  /** Local-only: read stored bytes for authorized streaming. S3 adapters return null. */
  readLocal?(storageKey: string): Promise<LocalFile | null>;
  /** Read first N bytes for MIME sniffing (avoids loading large objects). */
  readPrefix?(storageKey: string, maxBytes: number): Promise<Uint8Array | null>;
  /** Local-only: open a readable stream for authorized download. */
  openReadStream?(storageKey: string): Promise<import("node:stream").Readable | null>;
  /** Local-only: stream an upload to storage with a hard byte cap. Returns bytes written. */
  putStream?(storageKey: string, body: import("node:stream").Readable, contentType: string, maxBytes: number): Promise<number>;
}
