import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const MAX_WS_MESSAGE_BYTES = 256 * 1024;

export type WsOpcode = 0x1 | 0x2 | 0x8 | 0x9 | 0xa;

export interface WsFrame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

export function computeAcceptKey(secWebSocketKey: string): string {
  return createHash("sha1").update(secWebSocketKey + WS_GUID).digest("base64");
}

export function isUpgradeRequest(req: IncomingMessage): boolean {
  const upgrade = headerToken(req.headers.upgrade);
  const conn = headerTokens(req.headers.connection);
  return req.method === "GET" && upgrade === "websocket" && conn.includes("upgrade");
}

export function getSecWebSocketKey(req: IncomingMessage): string | null {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string") return null;
  // RFC6455: base64-encoded 16-byte value.
  if (!/^[A-Za-z0-9+/=]{16,64}$/.test(key)) return null;
  try {
    const buf = Buffer.from(key, "base64");
    if (buf.length !== 16) return null;
  } catch {
    return null;
  }
  return key;
}

function headerToken(v: string | string[] | undefined): string {
  if (typeof v !== "string") return "";
  return v.trim().toLowerCase();
}

function headerTokens(v: string | string[] | undefined): string[] {
  const raw = Array.isArray(v) ? v.join(",") : (v ?? "");
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function encodeFrame(opcode: number, payload: Buffer | string, fin = true): Buffer {
  const body = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  const len = body.length;
  let headerLen = 2;
  if (len > 65535) headerLen = 10;
  else if (len > 125) headerLen = 4;
  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
  if (len <= 125) {
    out[1] = len;
  } else if (len <= 65535) {
    out[1] = 126;
    out.writeUInt16BE(len, 2);
  } else {
    out[1] = 127;
    out.writeBigUInt64BE(BigInt(len), 2);
  }
  body.copy(out, headerLen);
  return out;
}

export function encodeText(text: string): Buffer {
  return encodeFrame(0x1, text, true);
}

export function encodePong(payload: Buffer = Buffer.alloc(0)): Buffer {
  return encodeFrame(0xa, payload, true);
}

export function encodePing(payload: Buffer = Buffer.alloc(0)): Buffer {
  return encodeFrame(0x9, payload, true);
}

export function encodeClose(code = 1000, reason = ""): Buffer {
  const reasonBuf = Buffer.from(reason, "utf8").subarray(0, 123);
  const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return encodeFrame(0x8, payload, true);
}

export class FrameParseError extends Error {
  code: number;
  constructor(message: string, code = 1002) {
    super(message);
    this.name = "FrameParseError";
    this.code = code;
  }
}

/**
 * Incremental WebSocket frame decoder for masked client frames.
 * Only unfragmented text/binary + control frames are accepted; fragmented
 * messages are rejected (1009/1003) to keep the surface minimal/safe.
 */
export class WsFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentOpcode: number | null = null;
  private fragmentBytes = 0;

  push(chunk: Buffer): WsFrame[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames: WsFrame[] = [];
    while (true) {
      const parsed = this.tryParseOne();
      if (!parsed) break;
      this.buffer = this.buffer.subarray(parsed.consumed);
      const frame = parsed.frame;
      if (frame.opcode === 0x0) {
        // Continuation: only accept if we were collecting and total stays bounded.
        if (this.fragmentOpcode === null) throw new FrameParseError("unexpected continuation");
        this.fragmentBytes += frame.payload.length;
        if (this.fragmentBytes > MAX_WS_MESSAGE_BYTES) throw new FrameParseError("message too large", 1009);
        this.fragments.push(frame.payload);
        if (frame.fin) {
          const payload = Buffer.concat(this.fragments);
          const opcode = this.fragmentOpcode;
          this.fragments = [];
          this.fragmentOpcode = null;
          this.fragmentBytes = 0;
          frames.push({ fin: true, opcode, payload });
        }
        continue;
      }

      const isControl = frame.opcode >= 0x8;
      if (isControl) {
        // Control frames must not be fragmented.
        if (!frame.fin) throw new FrameParseError("fragmented control frame");
        frames.push(frame);
        continue;
      }

      if (frame.opcode !== 0x1 && frame.opcode !== 0x2) {
        throw new FrameParseError("unsupported opcode", 1003);
      }

      if (frame.fin) {
        if (this.fragmentOpcode !== null) throw new FrameParseError("interleaved data frame");
        frames.push(frame);
      } else {
        // Start fragmented message.
        if (this.fragmentOpcode !== null) throw new FrameParseError("interleaved fragment");
        this.fragmentOpcode = frame.opcode;
        this.fragments = [frame.payload];
        this.fragmentBytes = frame.payload.length;
        if (this.fragmentBytes > MAX_WS_MESSAGE_BYTES) throw new FrameParseError("message too large", 1009);
      }
    }
    return frames;
  }

  private tryParseOne(): { frame: WsFrame; consumed: number } | null {
    if (this.buffer.length < 2) return null;
    const b0 = this.buffer[0];
    const b1 = this.buffer[1];
    if (b0 === undefined || b1 === undefined) return null;
    const fin = (b0 & 0x80) !== 0;
    const rsv = b0 & 0x70;
    if (rsv !== 0) throw new FrameParseError("RSV bits set");
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;

    if (len === 126) {
      if (this.buffer.length < offset + 2) return null;
      len = this.buffer.readUInt16BE(offset);
      offset += 2;
    } else if (len === 127) {
      if (this.buffer.length < offset + 8) return null;
      const big = this.buffer.readBigUInt64BE(offset);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new FrameParseError("frame too large", 1009);
      len = Number(big);
      offset += 8;
    }

    if (len > MAX_WS_MESSAGE_BYTES) throw new FrameParseError("frame too large", 1009);

    const maskLen = masked ? 4 : 0;
    const total = offset + maskLen + len;
    if (this.buffer.length < total) return null;

    const payload = Buffer.from(this.buffer.subarray(offset + maskLen, total));
    if (masked) {
      const mask = this.buffer.subarray(offset, offset + 4);
      for (let i = 0; i < payload.length; i++) {
        payload[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
      }
    } else {
      // Client-to-server frames MUST be masked. Reject unmasked.
      throw new FrameParseError("unmasked client frame", 1002);
    }

    return { frame: { fin, opcode, payload }, consumed: total };
  }
}

export function rejectUpgrade(
  socket: Duplex,
  status: number,
  message: string,
  extraHeaders: Record<string, string> = {},
): void {
  const reason =
    status === 401 ? "Unauthorized" :
    status === 429 ? "Too Many Requests" :
    status === 503 ? "Service Unavailable" :
    "Bad Request";
  const code =
    status === 401 ? "unauthorized" :
    status === 429 ? "rate_limited" :
    status === 503 ? "unavailable" :
    "bad_request";
  const body = JSON.stringify({ error: { code, message } });
  const headerLines = Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  const res =
    `HTTP/1.1 ${status} ${reason}\r\n` +
    "Content-Type: application/json; charset=utf-8\r\n" +
    "Connection: close\r\n" +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    headerLines +
    "\r\n" +
    body;
  try {
    socket.write(res);
  } finally {
    socket.destroy();
  }
}

export function writeUpgrade(socket: Duplex, acceptKey: string, protocol?: string): void {
  const res =
    "HTTP/1.1 101 Switching Protocols\r\n" +
    "Upgrade: websocket\r\n" +
    "Connection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${acceptKey}\r\n` +
    (protocol ? `Sec-WebSocket-Protocol: ${protocol}\r\n` : "") +
    "\r\n";
  socket.write(res);
}
