/** Shared REST contracts (Web + Server). Android mirrors these shapes. */

// --- primitives ---
export type Uuid = string;
export type IsoDateTime = string; // ISO-8601 UTC, e.g. 2026-12-31T12:00:00.000Z

// --- errors ---
export type FieldErrors = Record<string, string[]>;

export interface ErrorEnvelope {
  code: string;
  message: string;
  fieldErrors?: FieldErrors;
}

// --- pagination (cursor-based) ---
export interface CursorPageParams {
  cursor?: Uuid;
  limit?: number;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: Uuid | null;
}

// --- DTOs ---
export interface UserDTO {
  id: Uuid;
  username: string;
  avatarUrl: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export type ConversationKind = 'dm' | 'group';

export interface ConversationDTO {
  id: Uuid;
  kind: ConversationKind;
  title: string | null; // group name; null for DMs
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  lastMessageAt: IsoDateTime | null;
}

export interface MemberDTO {
  conversationId: Uuid;
  userId: Uuid;
  nicknameOverride: string | null;
  lastReadAt: IsoDateTime | null;
  joinedAt: IsoDateTime;
}

export type MediaKind = 'photo' | 'video' | 'voice';
export type MediaStatus = 'pending' | 'ready' | 'deleted';

export interface MediaDTO {
  id: Uuid;
  ownerId: Uuid;
  kind: MediaKind;
  status: MediaStatus;
  mimeType: string;
  sizeBytes: number;
  originalName: string | null;
  createdAt: IsoDateTime;
}

export interface MessageDTO {
  id: Uuid;
  conversationId: Uuid;
  senderId: Uuid;
  clientMessageId: Uuid;
  body: string | null;
  mediaId: Uuid | null;
  replyToMessageId: Uuid | null;
  createdAt: IsoDateTime;
}

export interface NoteDTO {
  id: Uuid;
  userId: Uuid;
  text: string;
  createdAt: IsoDateTime;
  expiresAt: IsoDateTime;
}

export interface ReactionDTO {
  messageId: Uuid;
  userId: Uuid;
  emoji: string;
  createdAt: IsoDateTime;
}

// --- request types ---
export interface CreateDmRequest {
  kind: 'dm';
  participantUserId: Uuid;
}

export interface CreateGroupRequest {
  kind: 'group';
  title: string;
  participantUserIds: Uuid[];
}

export type CreateConversationRequest = CreateDmRequest | CreateGroupRequest;

export interface SendMessageRequest {
  conversationId: Uuid;
  clientMessageId: Uuid;
  body?: string | null;
  mediaId?: Uuid | null;
  replyToMessageId?: Uuid | null;
}

export interface CreateNoteRequest {
  text: string;
}

export interface SetReactionRequest {
  emoji: string;
}

// --- auth (Ticket 5; promoted from server/web local stopgaps by Chief integration) ---
export interface SignupRequest {
  username: string;
  password: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface AuthResponse {
  user: UserDTO;
  token: string; // opaque bearer token; only its SHA-256 hash is stored server-side
  expiresAt: IsoDateTime;
}

export interface UpdateMeRequest {
  avatarMediaId?: Uuid | null; // reference to media_assets.id; URL resolution is Ticket 10
  displayName?: string | null;
}

export interface MeResponse {
  user: UserDTO;
}

// --- runtime type guards (cheap, hand-rolled) ---
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isString(v: unknown): v is string {
  return typeof v === 'string';
}

function isNullableString(v: unknown): v is string | null {
  return v === null || isString(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isString);
}

function isIsoDateTime(v: unknown): v is IsoDateTime {
  // Cheap check: ISO-8601 UTC shape ending with Z.
  return isString(v) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v);
}

function isUuid(v: unknown): v is Uuid {
  return isString(v) && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

export function isErrorEnvelope(v: unknown): v is ErrorEnvelope {
  if (!isObject(v) || !isString(v.code) || !isString(v.message)) return false;
  if (v.fieldErrors === undefined) return true;
  if (!isObject(v.fieldErrors)) return false;
  return Object.values(v.fieldErrors).every(isStringArray);
}

export function isUserDTO(v: unknown): v is UserDTO {
  return isObject(v)
    && isUuid(v.id)
    && isString(v.username)
    && isNullableString(v.avatarUrl)
    && isIsoDateTime(v.createdAt)
    && isIsoDateTime(v.updatedAt);
}

export function isConversationDTO(v: unknown): v is ConversationDTO {
  return isObject(v)
    && isUuid(v.id)
    && (v.kind === 'dm' || v.kind === 'group')
    && isNullableString(v.title)
    && isIsoDateTime(v.createdAt)
    && isIsoDateTime(v.updatedAt)
    && (v.lastMessageAt === null || isIsoDateTime(v.lastMessageAt));
}

export function isMemberDTO(v: unknown): v is MemberDTO {
  return isObject(v)
    && isUuid(v.conversationId)
    && isUuid(v.userId)
    && isNullableString(v.nicknameOverride)
    && (v.lastReadAt === null || isIsoDateTime(v.lastReadAt))
    && isIsoDateTime(v.joinedAt);
}

export function isMediaDTO(v: unknown): v is MediaDTO {
  return isObject(v)
    && isUuid(v.id)
    && isUuid(v.ownerId)
    && (v.kind === 'photo' || v.kind === 'video' || v.kind === 'voice')
    && (v.status === 'pending' || v.status === 'ready' || v.status === 'deleted')
    && isString(v.mimeType)
    && typeof v.sizeBytes === 'number' && Number.isInteger(v.sizeBytes) && v.sizeBytes >= 0
    && isNullableString(v.originalName)
    && isIsoDateTime(v.createdAt);
}

export function isMessageDTO(v: unknown): v is MessageDTO {
  return isObject(v)
    && isUuid(v.id)
    && isUuid(v.conversationId)
    && isUuid(v.senderId)
    && isUuid(v.clientMessageId)
    && isNullableString(v.body)
    && (v.mediaId === null || isUuid(v.mediaId))
    && (v.replyToMessageId === null || isUuid(v.replyToMessageId))
    && isIsoDateTime(v.createdAt);
}

export function isNoteDTO(v: unknown): v is NoteDTO {
  return isObject(v)
    && isUuid(v.id)
    && isUuid(v.userId)
    && isString(v.text)
    && isIsoDateTime(v.createdAt)
    && isIsoDateTime(v.expiresAt);
}

export function isReactionDTO(v: unknown): v is ReactionDTO {
  return isObject(v)
    && isUuid(v.messageId)
    && isUuid(v.userId)
    && isString(v.emoji)
    && isIsoDateTime(v.createdAt);
}

export function isCursorPage<T>(v: unknown, isItem: (x: unknown) => x is T): v is CursorPage<T> {
  return isObject(v)
    && Array.isArray(v.items)
    && v.items.every(isItem)
    && (v.nextCursor === null || isUuid(v.nextCursor));
}

export function isCreateConversationRequest(v: unknown): v is CreateConversationRequest {
  if (!isObject(v)) return false;
  if (v.kind === 'dm') return isUuid(v.participantUserId);
  if (v.kind === 'group') return isString(v.title) && isStringArray(v.participantUserIds) && v.participantUserIds.every(isUuid);
  return false;
}

export function isSendMessageRequest(v: unknown): v is SendMessageRequest {
  if (!isObject(v)) return false;
  if (!isUuid(v.conversationId) || !isUuid(v.clientMessageId)) return false;
  if (v.body !== undefined && !isNullableString(v.body)) return false;
  if (v.mediaId !== undefined && !(v.mediaId === null || isUuid(v.mediaId))) return false;
  if (v.replyToMessageId !== undefined && !(v.replyToMessageId === null || isUuid(v.replyToMessageId))) return false;
  return true;
}

export function isCreateNoteRequest(v: unknown): v is CreateNoteRequest {
  return isObject(v) && isString(v.text);
}

export function isSetReactionRequest(v: unknown): v is SetReactionRequest {
  return isObject(v) && isString(v.emoji);
}
