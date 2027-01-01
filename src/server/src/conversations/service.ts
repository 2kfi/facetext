import type { Db } from "../db/types.ts";
import type {
  ConversationDTO,
  CreateConversationRequest,
  ErrorEnvelope,
  MemberDTO,
  NoteDTO,
  UserDTO,
} from "../../../shared/api.ts";
import { authenticateBearer, toUserDTO } from "../auth/service.ts";
import * as conversationsRepo from "../db/repos/conversations.ts";
import * as notesRepo from "../db/repos/notes.ts";
import * as usersRepo from "../db/repos/users.ts";
import { isCreateConversationRequest, isCreateNoteRequest } from "../../../shared/api.ts";
import type { ConversationRow, ConversationMemberRow, NoteRow } from "../db/models.ts";

export type SvcResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: ErrorEnvelope };

function err(
  status: number,
  code: string,
  message: string,
  fieldErrors?: Record<string, string[]>,
): SvcResult<never> {
  return { ok: false, status, error: fieldErrors ? { code, message, fieldErrors } : { code, message } };
}

export async function requireAuth(
  db: Db,
  authHeader: string | undefined,
): Promise<SvcResult<{ userId: string; user: UserDTO }>> {
  const auth = await authenticateBearer(db, authHeader);
  if (!auth.ok) return auth;
  return { ok: true, value: { userId: auth.value.user.id, user: toUserDTO(auth.value.user) } };
}

async function requireMember(db: Db, conversationId: string, userId: string): Promise<SvcResult<ConversationMemberRow>> {
  const member = await conversationsRepo.findMember(db, conversationId, userId);
  if (!member) return err(403, "forbidden", "You are not a member of this conversation.");
  return { ok: true, value: member };
}

async function conversationLastMessageAt(db: Db, conversationId: string): Promise<string | null> {
  const row = await db.queryOne<{ max_created_at: string | null }>(
    `SELECT MAX(created_at) AS max_created_at FROM messages WHERE conversation_id = ?`,
    [conversationId],
  );
  return row?.max_created_at ?? null;
}

export async function toConversationDTO(db: Db, row: ConversationRow): Promise<ConversationDTO> {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastMessageAt: await conversationLastMessageAt(db, row.id),
  };
}

export function toMemberDTO(row: ConversationMemberRow): MemberDTO {
  return {
    conversationId: row.conversation_id,
    userId: row.user_id,
    nicknameOverride: row.nickname_override,
    lastReadAt: row.last_read_at,
    joinedAt: row.joined_at,
  };
}

export function toNoteDTO(row: NoteRow): NoteDTO {
  return {
    id: row.id,
    userId: row.user_id,
    text: row.body,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

const MAX_TITLE_LEN = 100;
const MAX_NICKNAME_LEN = 64;
const MAX_NOTE_LEN = 280;

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

export function validateCreateConversation(input: unknown): SvcResult<CreateConversationRequest> {
  if (!isCreateConversationRequest(input)) {
    return err(400, "validation_error", "Invalid conversation payload.");
  }
  if (input.kind === "group") {
    const title = input.title.trim();
    if (title.length === 0 || title.length > MAX_TITLE_LEN) {
      return err(400, "validation_error", "Group title is invalid.", {
        title: [`Must be 1-${MAX_TITLE_LEN} characters.`],
      });
    }
    if (input.participantUserIds.length === 0) {
      return err(400, "validation_error", "Group must include at least one participant.", {
        participantUserIds: ["Must include at least one participant."],
      });
    }
    if (input.participantUserIds.length > 49) {
      return err(400, "validation_error", "Too many participants.", {
        participantUserIds: ["Too many participants."],
      });
    }
    return { ok: true, value: { ...input, title } };
  }
  return { ok: true, value: input };
}

async function findExistingDm(db: Db, userA: string, userB: string): Promise<ConversationRow | null> {
  const [low, high] = [userA, userB].sort();
  const pair = await db.queryOne<{ conversation_id: string }>(
    `SELECT conversation_id FROM dm_pairs WHERE user_low = ? AND user_high = ?`,
    [low, high],
  );
  if (pair) return conversationsRepo.findConversationById(db, pair.conversation_id);

  // Legacy fallback (pre-dm_pairs rows).
  const rows = await db.query<ConversationRow>(
    `SELECT c.* FROM conversations c
     JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
     JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
     WHERE c.kind = 'dm'
     LIMIT 1`,
    [userA, userB],
  );
  return rows[0] ?? null;
}

async function ensureDmMembers(db: Db, conversationId: string, userIds: string[]): Promise<void> {
  for (const uid of userIds) {
    if (await conversationsRepo.findMember(db, conversationId, uid)) continue;
    try {
      await conversationsRepo.addMember(db, conversationId, uid);
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
}

export async function createConversation(
  db: Db,
  authHeader: string | undefined,
  body: unknown,
): Promise<SvcResult<{ conversation: ConversationDTO }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  const parsed = validateCreateConversation(body);
  if (!parsed.ok) return parsed;
  const req = parsed.value;

  if (req.kind === "dm") {
    if (req.participantUserId === auth.value.userId) {
      return err(400, "validation_error", "Cannot create a DM with yourself.", {
        participantUserId: ["Must be a different user."],
      });
    }
    const other = await usersRepo.findUserById(db, req.participantUserId);
    if (!other) return err(404, "not_found", "User not found.");
    const existing = await findExistingDm(db, auth.value.userId, req.participantUserId);
    if (existing) {
      await ensureDmMembers(db, existing.id, [auth.value.userId, req.participantUserId]);
      return { ok: true, value: { conversation: await toConversationDTO(db, existing) } };
    }
    try {
      const row = await conversationsRepo.createConversation(db, {
        kind: "dm",
        created_by: auth.value.userId,
        memberIds: [auth.value.userId, req.participantUserId],
      });
      return { ok: true, value: { conversation: await toConversationDTO(db, row) } };
    } catch (e) {
      if (isUniqueViolation(e)) {
        const raced = await findExistingDm(db, auth.value.userId, req.participantUserId);
        if (raced) {
          await ensureDmMembers(db, raced.id, [auth.value.userId, req.participantUserId]);
          return { ok: true, value: { conversation: await toConversationDTO(db, raced) } };
        }
      }
      throw e;
    }
  }

  // group
  const uniqParticipants = [...new Set(req.participantUserIds)].filter((id) => id !== auth.value.userId);
  if (uniqParticipants.length === 0) {
    return err(400, "validation_error", "Group must include at least one other participant.", {
      participantUserIds: ["Must include at least one other participant."],
    });
  }
  for (const id of uniqParticipants) {
    const u = await usersRepo.findUserById(db, id);
    if (!u) return err(404, "not_found", "Participant not found.");
  }
  const memberIds = [auth.value.userId, ...uniqParticipants];
  const row = await conversationsRepo.createConversation(db, {
    kind: "group",
    title: req.title,
    created_by: auth.value.userId,
    memberIds,
  });
  return { ok: true, value: { conversation: await toConversationDTO(db, row) } };
}

export async function listMyConversations(
  db: Db,
  authHeader: string | undefined,
): Promise<SvcResult<{ items: ConversationDTO[] }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  const rows = await conversationsRepo.listConversationsForUser(db, auth.value.userId);
  const items: ConversationDTO[] = [];
  for (const row of rows) items.push(await toConversationDTO(db, row));
  return { ok: true, value: { items } };
}

export async function getConversation(
  db: Db,
  authHeader: string | undefined,
  conversationId: string,
): Promise<SvcResult<{ conversation: ConversationDTO }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(conversationId)) return err(404, "not_found", "Conversation not found.");
  const conv = await conversationsRepo.findConversationById(db, conversationId);
  if (!conv) return err(404, "not_found", "Conversation not found.");
  const mem = await requireMember(db, conversationId, auth.value.userId);
  if (!mem.ok) return mem;
  return { ok: true, value: { conversation: await toConversationDTO(db, conv) } };
}

export async function listConversationMembers(
  db: Db,
  authHeader: string | undefined,
  conversationId: string,
): Promise<SvcResult<{ items: MemberDTO[] }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(conversationId)) return err(404, "not_found", "Conversation not found.");
  const conv = await conversationsRepo.findConversationById(db, conversationId);
  if (!conv) return err(404, "not_found", "Conversation not found.");
  const mem = await requireMember(db, conversationId, auth.value.userId);
  if (!mem.ok) return mem;
  const rows = await conversationsRepo.listMembers(db, conversationId);
  return { ok: true, value: { items: rows.map(toMemberDTO) } };
}

export async function addConversationMember(
  db: Db,
  authHeader: string | undefined,
  conversationId: string,
  body: unknown,
): Promise<SvcResult<{ member: MemberDTO }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(conversationId)) return err(404, "not_found", "Conversation not found.");
  const conv = await conversationsRepo.findConversationById(db, conversationId);
  if (!conv) return err(404, "not_found", "Conversation not found.");
  const mem = await requireMember(db, conversationId, auth.value.userId);
  if (!mem.ok) return mem;
  if (conv.kind === "dm") return err(400, "invalid_request", "Cannot add members to a DM.");

  const parsed = parseAddMemberBody(body);
  if (!parsed.ok) return parsed;
  const target = await usersRepo.findUserById(db, parsed.value.userId);
  if (!target) return err(404, "not_found", "User not found.");
  const existing = await conversationsRepo.findMember(db, conversationId, parsed.value.userId);
  if (existing) return { ok: true, value: { member: toMemberDTO(existing) } };

  try {
    const added = await db.transaction(async (tx) => {
      const dup = await conversationsRepo.findMember(tx, conversationId, parsed.value.userId);
      if (dup) return { ok: true as const, row: dup, full: false as const };
      const count = await tx.queryOne<{ n: number | string }>(
        `SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id = ?`,
        [conversationId],
      );
      if (Number(count?.n ?? 0) >= 50) return { ok: false as const, full: true as const };
      const row = await conversationsRepo.addMember(tx, conversationId, parsed.value.userId);
      return { ok: true as const, row, full: false as const };
    });
    if (!added.ok) {
      return err(400, "validation_error", "Too many participants.", {
        participantUserIds: ["Too many participants."],
      });
    }
    return { ok: true, value: { member: toMemberDTO(added.row) } };
  } catch (e) {
    if (isUniqueViolation(e)) {
      const raced = await conversationsRepo.findMember(db, conversationId, parsed.value.userId);
      if (raced) return { ok: true, value: { member: toMemberDTO(raced) } };
    }
    throw e;
  }
}

function parseAddMemberBody(body: unknown): SvcResult<{ userId: string }> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return err(400, "invalid_request", "Invalid JSON body.");
  }
  const b = body as Record<string, unknown>;
  if (typeof b.userId !== "string" || !isUuid(b.userId)) {
    return err(400, "validation_error", "userId is required.", { userId: ["Must be a valid UUID."] });
  }
  return { ok: true, value: { userId: b.userId } };
}

export async function removeConversationMember(
  db: Db,
  authHeader: string | undefined,
  conversationId: string,
  targetUserId: string,
): Promise<SvcResult<{ removed: true }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(conversationId)) return err(404, "not_found", "Conversation not found.");
  if (!isUuid(targetUserId)) return err(404, "not_found", "Member not found.");
  const conv = await conversationsRepo.findConversationById(db, conversationId);
  if (!conv) return err(404, "not_found", "Conversation not found.");
  const mem = await requireMember(db, conversationId, auth.value.userId);
  if (!mem.ok) return mem;

  // Any member may remove themselves; members may remove others in groups (no admin model yet).
  // shortcut: no owner/admin role enforcement; add role checks when roles land.
  if (conv.kind === "dm" && targetUserId !== auth.value.userId) {
    return err(400, "invalid_request", "Cannot remove other members from a DM.");
  }
  const target = await conversationsRepo.findMember(db, conversationId, targetUserId);
  if (!target) return err(404, "not_found", "Member not found.");
  await conversationsRepo.removeMember(db, conversationId, targetUserId);
  return { ok: true, value: { removed: true } };
}

export async function patchMyMembership(
  db: Db,
  authHeader: string | undefined,
  conversationId: string,
  body: unknown,
): Promise<SvcResult<{ member: MemberDTO }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(conversationId)) return err(404, "not_found", "Conversation not found.");
  const conv = await conversationsRepo.findConversationById(db, conversationId);
  if (!conv) return err(404, "not_found", "Conversation not found.");
  const mem = await requireMember(db, conversationId, auth.value.userId);
  if (!mem.ok) return mem;

  const parsed = parsePatchMemberBody(body);
  if (!parsed.ok) return parsed;

  const updated = await conversationsRepo.updateMember(db, conversationId, auth.value.userId, parsed.value);
  if (!updated) return err(404, "not_found", "Member not found.");
  return { ok: true, value: { member: toMemberDTO(updated) } };
}

function parsePatchMemberBody(
  body: unknown,
): SvcResult<{ nickname_override?: string | null; last_read_at?: string | null }> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return err(400, "invalid_request", "Invalid JSON body.");
  }
  const b = body as Record<string, unknown>;
  const out: { nickname_override?: string | null; last_read_at?: string | null } = {};
  if ("nicknameOverride" in b) {
    if (!(b.nicknameOverride === null || typeof b.nicknameOverride === "string")) {
      return err(400, "validation_error", "nicknameOverride must be a string or null.", {
        nicknameOverride: ["Must be a string or null."],
      });
    }
    if (typeof b.nicknameOverride === "string") {
      const nick = b.nicknameOverride.trim();
      if (nick.length === 0 || nick.length > MAX_NICKNAME_LEN) {
        return err(400, "validation_error", "nicknameOverride length is invalid.", {
          nicknameOverride: [`Must be 1-${MAX_NICKNAME_LEN} characters.`],
        });
      }
      out.nickname_override = nick;
    } else {
      out.nickname_override = null;
    }
  }
  if ("lastReadAt" in b) {
    if (!(b.lastReadAt === null || (typeof b.lastReadAt === "string" && isAcceptableLastReadAt(b.lastReadAt)))) {
      return err(400, "validation_error", "lastReadAt must be an ISO datetime or null.", {
        lastReadAt: ["Must be an ISO-8601 UTC datetime (not far in the future) or null."],
      });
    }
    out.last_read_at = b.lastReadAt as string | null;
  }
  if (Object.keys(out).length === 0) {
    return err(400, "validation_error", "No supported fields to update.");
  }
  return { ok: true, value: out };
}

const MAX_LAST_READ_SKEW_MS = 5 * 60 * 1000;

function isIso(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v);
}

function isAcceptableLastReadAt(v: string): boolean {
  if (!isIso(v)) return false;
  const t = Date.parse(v);
  if (Number.isNaN(t)) return false;
  return t <= Date.now() + MAX_LAST_READ_SKEW_MS;
}

export async function markConversationRead(
  db: Db,
  authHeader: string | undefined,
  conversationId: string,
  body: unknown,
): Promise<SvcResult<{ member: MemberDTO }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(conversationId)) return err(404, "not_found", "Conversation not found.");
  const conv = await conversationsRepo.findConversationById(db, conversationId);
  if (!conv) return err(404, "not_found", "Conversation not found.");
  const mem = await requireMember(db, conversationId, auth.value.userId);
  if (!mem.ok) return mem;

  let at = new Date().toISOString();
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    if ("lastReadAt" in b) {
      if (!(typeof b.lastReadAt === "string" && isAcceptableLastReadAt(b.lastReadAt))) {
        return err(400, "validation_error", "lastReadAt must be an ISO datetime.", {
          lastReadAt: ["Must be an ISO-8601 UTC datetime (not far in the future)."],
        });
      }
      at = b.lastReadAt;
    }
  }
  const updated = await conversationsRepo.updateMember(db, conversationId, auth.value.userId, { last_read_at: at });
  if (!updated) return err(404, "not_found", "Member not found.");
  return { ok: true, value: { member: toMemberDTO(updated) } };
}

// --- Notes ---

export async function createNote(
  db: Db,
  authHeader: string | undefined,
  body: unknown,
): Promise<SvcResult<{ note: NoteDTO }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  if (!isCreateNoteRequest(body)) return err(400, "validation_error", "Invalid note payload.");
  const text = body.text.trim();
  if (text.length === 0 || text.length > MAX_NOTE_LEN) {
    return err(400, "validation_error", "Note text is invalid.", { text: [`Must be 1-${MAX_NOTE_LEN} characters.`] });
  }
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const nowIso = now.toISOString();

  const row = await db.transaction(async (tx) => {
    // Enforce one active note per user by replacing any active note in the same transaction.
    await tx.run(`DELETE FROM notes WHERE user_id = ? AND expires_at > ?`, [auth.value.userId, nowIso]);
    return notesRepo.createNote(tx as Db, { user_id: auth.value.userId, body: text, expires_at: expiresAt });
  });
  return { ok: true, value: { note: toNoteDTO(row) } };
}

export async function getMyActiveNote(
  db: Db,
  authHeader: string | undefined,
): Promise<SvcResult<{ note: NoteDTO | null }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  const row = await notesRepo.findActiveNoteForUser(db, auth.value.userId);
  return { ok: true, value: { note: row ? toNoteDTO(row) : null } };
}

export async function getUserActiveNote(
  db: Db,
  authHeader: string | undefined,
  userId: string,
): Promise<SvcResult<{ note: NoteDTO | null }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(userId)) return err(404, "not_found", "User not found.");
  const target = await usersRepo.findUserById(db, userId);
  if (!target) return err(404, "not_found", "User not found.");
  const row = await notesRepo.findActiveNoteForUser(db, userId);
  return { ok: true, value: { note: row ? toNoteDTO(row) : null } };
}

export async function deleteNote(
  db: Db,
  authHeader: string | undefined,
  noteId: string,
): Promise<SvcResult<{ deleted: true }>> {
  const auth = await requireAuth(db, authHeader);
  if (!auth.ok) return auth;
  if (!isUuid(noteId)) return err(404, "not_found", "Note not found.");
  const deleted = await notesRepo.deleteNote(db, noteId, auth.value.userId);
  if (!deleted) return err(404, "not_found", "Note not found.");
  return { ok: true, value: { deleted: true } };
}

function isUniqueViolation(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /unique|constraint/i.test(msg);
}
