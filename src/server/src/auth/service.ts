import type { Db } from "../db/types.ts";
import type { UserRow } from "../db/models.ts";
import type { UserDTO, ErrorEnvelope } from "../../../shared/api.ts";
import { createUser, findUserById, findUserByUsername, updateUserProfile } from "../db/repos/users.ts";
import { findMediaAssetById } from "../db/repos/media.ts";
import { createSession, findActiveSessionByTokenHash, revokeSession } from "../db/repos/sessions.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import { generateToken, hashToken, sessionExpiry } from "./token.ts";
import type { AuthResponse, LoginRequest, MeResponse, SignupRequest, UpdateMeRequest } from "./types.ts";

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; status: number; error: ErrorEnvelope };

const USERNAME_RE = /^[a-z0-9_]{3,32}$/;
const MIN_PASSWORD_LEN = 8;
const MAX_PASSWORD_LEN = 128;
const MAX_DISPLAY_NAME_LEN = 64;

export function toUserDTO(row: UserRow): UserDTO {
  return {
    id: row.id,
    username: row.username,
    // avatarUrl carries the avatar media reference until Ticket 10 adds URL resolution.
    avatarUrl: row.avatar_media_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function err(status: number, code: string, message: string, fieldErrors?: Record<string, string[]>): ServiceResult<never> {
  return { ok: false, status, error: fieldErrors ? { code, message, fieldErrors } : { code, message } };
}

function normalizeUsername(u: string): string {
  // Canonicalize for case-insensitive uniqueness/lookups; validation runs on normalized value.
  return u.trim().toLowerCase();
}

export function validateSignup(input: unknown): ServiceResult<SignupRequest> {
  if (!input || typeof input !== "object") return err(400, "invalid_request", "Invalid JSON body.");
  const b = input as Record<string, unknown>;
  const fieldErrors: Record<string, string[]> = {};
  const username = typeof b.username === "string" ? normalizeUsername(b.username) : "";
  const password = typeof b.password === "string" ? b.password : "";
  if (!USERNAME_RE.test(username)) fieldErrors.username = ["Username must be 3-32 chars: letters, numbers, underscore."];
  if (password.length < MIN_PASSWORD_LEN || password.length > MAX_PASSWORD_LEN) {
    fieldErrors.password = [`Password must be ${MIN_PASSWORD_LEN}-${MAX_PASSWORD_LEN} characters.`];
  }
  if (Object.keys(fieldErrors).length > 0) return err(400, "validation_error", "Invalid signup data.", fieldErrors);
  return { ok: true, value: { username, password } };
}

export function validateLogin(input: unknown): ServiceResult<LoginRequest> {
  if (!input || typeof input !== "object") return err(400, "invalid_request", "Invalid JSON body.");
  const b = input as Record<string, unknown>;
  const username = typeof b.username === "string" ? normalizeUsername(b.username) : "";
  const password = typeof b.password === "string" ? b.password : "";
  if (!username || !password) return err(400, "validation_error", "Username and password are required.");
  if (password.length > MAX_PASSWORD_LEN) return err(400, "validation_error", "Invalid credentials.");
  return { ok: true, value: { username, password } };
}

export async function signup(db: Db, input: SignupRequest): Promise<ServiceResult<AuthResponse>> {
  const existing = await findUserByUsername(db, input.username);
  if (existing) return err(409, "username_taken", "Username is already taken.");

  const password_hash = await hashPassword(input.password);
  let user;
  try {
    user = await createUser(db, { username: input.username, password_hash });
  } catch (e) {
    // Race on unique username.
    if (isUniqueViolation(e)) return err(409, "username_taken", "Username is already taken.");
    throw e;
  }
  const token = generateToken();
  const expiresAt = sessionExpiry();
  await createSession(db, { user_id: user.id, token_hash: hashToken(token), expires_at: expiresAt });
  return { ok: true, value: { user: toUserDTO(user), token, expiresAt } };
}

export async function login(db: Db, input: LoginRequest): Promise<ServiceResult<AuthResponse>> {
  const user = await findUserByUsername(db, input.username);
  // Run verification even when user missing to reduce username-enumeration timing signal.
  const passwordHash = user?.password_hash ?? "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==$16384$8$1$64";
  const ok = await verifyPassword(input.password, passwordHash);
  if (!user || !ok) return err(401, "invalid_credentials", "Invalid username or password.");

  const token = generateToken();
  const expiresAt = sessionExpiry();
  await createSession(db, { user_id: user.id, token_hash: hashToken(token), expires_at: expiresAt });
  return { ok: true, value: { user: toUserDTO(user), token, expiresAt } };
}

export async function authenticateBearer(db: Db, authHeader: string | undefined): Promise<ServiceResult<{ user: UserRow; sessionId: string }>> {
  const token = parseBearer(authHeader);
  if (!token) return err(401, "unauthorized", "Missing or invalid Authorization header.");
  const session = await findActiveSessionByTokenHash(db, hashToken(token), new Date().toISOString());
  if (!session) return err(401, "unauthorized", "Invalid or expired session.");
  const user = await findUserById(db, session.user_id);
  if (!user) return err(401, "unauthorized", "Invalid or expired session.");
  return { ok: true, value: { user, sessionId: session.id } };
}

export async function logout(db: Db, sessionId: string): Promise<void> {
  await revokeSession(db, sessionId);
}

export function validateUpdateMe(input: unknown): ServiceResult<UpdateMeRequest> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return err(400, "invalid_request", "Invalid JSON body.");
  }
  const b = input as Record<string, unknown>;
  const out: UpdateMeRequest = {};
  if ("avatarMediaId" in b) {
    if (!(b.avatarMediaId === null || typeof b.avatarMediaId === "string")) {
      return err(400, "validation_error", "avatarMediaId must be a string or null.", { avatarMediaId: ["Must be a string or null."] });
    }
    if (typeof b.avatarMediaId === "string" && b.avatarMediaId.length > 200) {
      return err(400, "validation_error", "avatarMediaId is too long.", { avatarMediaId: ["Too long."] });
    }
    out.avatarMediaId = b.avatarMediaId;
  }
  if ("displayName" in b) {
    if (!(b.displayName === null || typeof b.displayName === "string")) {
      return err(400, "validation_error", "displayName must be a string or null.", { displayName: ["Must be a string or null."] });
    }
    if (typeof b.displayName === "string") {
      const dn = b.displayName.trim();
      if (dn.length === 0 || dn.length > MAX_DISPLAY_NAME_LEN) {
        return err(400, "validation_error", "displayName length is invalid.", { displayName: [`Must be 1-${MAX_DISPLAY_NAME_LEN} characters.`] });
      }
      out.displayName = dn;
    } else {
      out.displayName = null;
    }
  }
  if (Object.keys(out).length === 0) {
    return err(400, "validation_error", "No supported fields to update.");
  }
  return { ok: true, value: out };
}

export async function getMe(db: Db, userId: string): Promise<ServiceResult<MeResponse>> {
  const user = await findUserById(db, userId);
  if (!user) return err(404, "not_found", "User not found.");
  return { ok: true, value: { user: toUserDTO(user) } };
}

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

export async function patchMe(db: Db, userId: string, patch: UpdateMeRequest): Promise<ServiceResult<MeResponse>> {
  const repoPatch: { display_name?: string | null; avatar_media_id?: string | null } = {};
  if ("displayName" in patch) repoPatch.display_name = patch.displayName ?? null;
  if ("avatarMediaId" in patch) {
    if (patch.avatarMediaId === null) {
      repoPatch.avatar_media_id = null;
    } else {
      if (!isUuid(patch.avatarMediaId)) {
        return err(400, "validation_error", "avatarMediaId must be a valid UUID.", { avatarMediaId: ["Must be a valid UUID."] });
      }
      const media = await findMediaAssetById(db, patch.avatarMediaId);
      if (!media) return err(404, "not_found", "Media not found.");
      if (media.owner_id !== userId) return err(403, "forbidden", "You do not own this media.");
      if (media.status !== "ready") {
        return err(400, "validation_error", "Avatar media is not ready.", { avatarMediaId: ["Media must be uploaded and ready."] });
      }
      repoPatch.avatar_media_id = patch.avatarMediaId;
    }
  }
  const updated = await updateUserProfile(db, userId, repoPatch);
  if (!updated) return err(404, "not_found", "User not found.");
  return { ok: true, value: { user: toUserDTO(updated) } };
}

function parseBearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = m?.[1]?.trim();
  if (!token) return null;
  // Bound size to avoid absurd inputs.
  if (token.length < 20 || token.length > 512) return null;
  return token;
}

function isUniqueViolation(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /unique|constraint/i.test(msg);
}
