import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

const N = 16384;
const r = 8;
const p = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;

function scrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, KEY_LEN, { N, r, p }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived as Buffer);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LEN);
  const derived = await scrypt(password, salt);
  return `scrypt$${salt.toString("base64")}$${derived.toString("base64")}$${N}$${r}$${p}$${KEY_LEN}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 7 || parts[0] !== "scrypt") return false;
  const [, saltB64, hashB64, nStr, rStr, pStr, keyLenStr] = parts;
  const salt = Buffer.from(saltB64!, "base64");
  const expected = Buffer.from(hashB64!, "base64");
  const n = Number(nStr);
  const rr = Number(rStr);
  const pp = Number(pStr);
  const keyLen = Number(keyLenStr);
  if (![n, rr, pp, keyLen].every((v) => Number.isInteger(v) && v > 0)) return false;
  if (salt.length === 0 || expected.length !== keyLen) return false;

  const derived = await new Promise<Buffer>((resolve, reject) => {
    scryptCb(password, salt, keyLen, { N: n, r: rr, p: pp }, (err, out) => {
      if (err) reject(err);
      else resolve(out as Buffer);
    });
  });
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}
