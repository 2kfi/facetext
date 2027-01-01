import type { ErrorEnvelope, MediaKind, MediaDTO, UserDTO } from "../../../shared/api";
import { isErrorEnvelope } from "../../../shared/api";
import type {
  AuthResponse,
  ConversationDTO,
  CreateConversationRequest,
  CreateNoteRequest,
  CursorPage,
  LoginRequest,
  MeResponse,
  MemberDTO,
  MessageDTO,
  NoteDTO,
  SendMessageRequest,
  SignupRequest,
  UpdateMeRequest,
} from "../../../shared/api";
import type { RtcConfig } from "../../../shared/rtc-config";
import type { ReactionDTO } from "../../../shared/api";

// Default to same-origin so the web UI works when served beside the API (Docker/single-host).
// For split dev (Vite on :5173, API on :3000) set VITE_API_BASE_URL explicitly.
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

// Persist token so refresh keeps the session (minimal durable fix). Cleared on sign-out.
const AUTH_TOKEN_KEY = "facetext.authToken";

function readStoredAuthToken(): string | null {
  try {
    const v = localStorage.getItem(AUTH_TOKEN_KEY);
    return v && v.trim() ? v : null;
  } catch {
    return null;
  }
}

let authToken: string | null = readStoredAuthToken();

export function getAuthToken(): string | null {
  return authToken;
}

export function setAuthToken(token: string | null): void {
  authToken = token;
  try {
    if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // localStorage unavailable; token remains in-memory for this tab.
  }
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors?: Record<string, string[]>;

  constructor(status: number, error: ErrorEnvelope) {
    super(error.message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = error.code;
    this.fieldErrors = error.fieldErrors;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (authToken) {
    headers.set("Authorization", `Bearer ${authToken}`);
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    if (isErrorEnvelope(data)) {
      throw new ApiClientError(res.status, data);
    }
    const fallbackMessage = text && text.trim() ? text.trim().slice(0, 200) : `Request failed (${res.status})`;
    throw new ApiClientError(res.status, {
      code: "http_error",
      message: fallbackMessage,
    });
  }

  if (data === null) {
    // Non-JSON success body (unexpected) — treat as empty.
    return undefined as T;
  }
  return data as T;
}

export function signup(input: SignupRequest): Promise<AuthResponse> {
  return request<AuthResponse>("/auth/signup", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function login(input: LoginRequest): Promise<AuthResponse> {
  return request<AuthResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function logout(): Promise<void> {
  // Best-effort server logout; caller clears local token regardless.
  await request<void>("/auth/logout", { method: "POST" });
}

export async function bootstrapPresence(): Promise<Record<string, Record<string, "online" | "offline">>> {
  // Best-effort bootstrap. If endpoint is absent (404) or unavailable, ignore and
  // rely on WS presence snapshot/updates when connected.
  try {
    const res = await request<{ presence?: Record<string, Record<string, "online" | "offline">> }>("/presence");
    if (res && typeof res === "object" && (res as { presence?: unknown }).presence && typeof (res as { presence?: unknown }).presence === "object") {
      return (res as { presence: Record<string, Record<string, "online" | "offline">> }).presence;
    }
  } catch {
    // graceful: no presence endpoint or not reachable
  }
  return {};
}

export function getMe(): Promise<MeResponse> {
  return request<MeResponse>("/me");
}

export async function getUser(id: string): Promise<UserDTO> {
  const res = await request<{ user: UserDTO }>(`/users/${encodeURIComponent(id)}`);
  return res.user;
}

export async function searchUsers(username: string): Promise<UserDTO[]> {
  const res = await request<{ items: UserDTO[] }>(
    `/users/search?username=${encodeURIComponent(username)}`,
  );
  return res.items;
}

export function patchMe(input: UpdateMeRequest): Promise<MeResponse> {
  return request<MeResponse>("/me", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function listConversations(): Promise<{ items: ConversationDTO[] }> {
  return request<{ items: ConversationDTO[] }>("/conversations");
}

export function getConversation(conversationId: string): Promise<{ conversation: ConversationDTO }> {
  return request<{ conversation: ConversationDTO }>(`/conversations/${encodeURIComponent(conversationId)}`);
}

export function listConversationMembers(conversationId: string): Promise<{ items: MemberDTO[] }> {
  return request<{ items: MemberDTO[] }>(`/conversations/${encodeURIComponent(conversationId)}/members`);
}

export function createConversation(input: CreateConversationRequest): Promise<{ conversation: ConversationDTO }> {
  return request<{ conversation: ConversationDTO }>("/conversations", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getMyNote(): Promise<{ note: NoteDTO | null }> {
  return request<{ note: NoteDTO | null }>("/notes/me");
}

export function getUserNote(userId: string): Promise<{ note: NoteDTO | null }> {
  return request<{ note: NoteDTO | null }>(`/notes/user/${encodeURIComponent(userId)}`);
}

export function createNote(input: CreateNoteRequest): Promise<{ note: NoteDTO }> {
  return request<{ note: NoteDTO }>("/notes", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function deleteNote(noteId: string): Promise<void> {
  return request<void>(`/notes/${encodeURIComponent(noteId)}`, { method: "DELETE" });
}

export function listMessages(
  conversationId: string,
  params: { cursor?: string; limit?: number } = {},
): Promise<CursorPage<MessageDTO>> {
  const q = new URLSearchParams();
  if (params.cursor) q.set("cursor", params.cursor);
  if (params.limit !== undefined) q.set("limit", String(params.limit));
  const suffix = q.size > 0 ? `?${q.toString()}` : "";
  return request<CursorPage<MessageDTO>>(
    `/conversations/${encodeURIComponent(conversationId)}/messages${suffix}`,
  );
}

export function sendMessage(input: SendMessageRequest): Promise<MessageDTO> {
  return request<MessageDTO>("/messages", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function markConversationRead(
  conversationId: string,
  body: { lastReadAt?: string } = {},
): Promise<{ member: MemberDTO }> {
  return request<{ member: MemberDTO }>(
    `/conversations/${encodeURIComponent(conversationId)}/read`,
    { method: "POST", body: JSON.stringify(body) },
  );
}

export function getRtcConfig(): Promise<RtcConfig> {
  return request<RtcConfig>("/rtc/config");
}

export interface MediaUploadIntent {
  media: MediaDTO;
  upload: { url: string; method: "PUT"; headers?: Record<string, string>; expiresAt: string };
}

// Client-side caps mirror server limits (server enforces; these are UX guards only).
export const MEDIA_MAX_BYTES: Record<MediaKind, number> = {
  photo: 25 * 1024 * 1024,
  video: 200 * 1024 * 1024,
  voice: 25 * 1024 * 1024,
};

export function createMediaIntent(input: {
  kind: MediaKind;
  mimeType: string;
  sizeBytes: number;
  conversationId?: string;
}): Promise<MediaUploadIntent> {
  return request<MediaUploadIntent>("/media/intents", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function uploadMediaToUrl(
  upload: MediaUploadIntent["upload"],
  file: Blob,
): Promise<void> {
  // PUT raw bytes. Use server-provided headers (S3 presign signs them).
  // Only attach app bearer auth for same-origin/API uploads (never to external storage).
  const headers = new Headers((upload as { headers?: Record<string, string> }).headers ?? {});
  const target = new URL(upload.url, window.location.origin);
  const apiOrigin = API_BASE_URL ? new URL(API_BASE_URL, window.location.origin).origin : window.location.origin;
  if ((target.origin === window.location.origin || target.origin === apiOrigin) && authToken) {
    headers.set("Authorization", `Bearer ${authToken}`);
  }
  const res = await fetch(upload.url, {
    method: upload.method,
    headers,
    body: file,
  });
  if (res.ok || res.status === 204) return;
  const text = await res.text().catch(() => "");
  let message = `Upload failed (${res.status})`;
  let code = "upload_failed";
  try {
    const data: unknown = JSON.parse(text);
    if (isErrorEnvelope(data)) {
      message = data.message;
      code = data.code;
    }
  } catch {
    // ignore parse error; fall back to generic message
  }
  throw new ApiClientError(res.status, { code, message });
}

export function completeMediaUpload(mediaId: string): Promise<{ media: MediaDTO }> {
  return request<{ media: MediaDTO }>(`/media/${encodeURIComponent(mediaId)}/complete`, {
    method: "POST",
  });
}



export function listConversationReactions(conversationId: string): Promise<{ items: ReactionDTO[] }> {
  return request<{ items: ReactionDTO[] }>(`/conversations/${encodeURIComponent(conversationId)}/reactions`);
}

export function setMessageReaction(messageId: string, emoji: string): Promise<{ reaction: ReactionDTO }> {
  return request<{ reaction: ReactionDTO }>(`/messages/${encodeURIComponent(messageId)}/reactions`, {
    method: "POST",
    body: JSON.stringify({ emoji }),
  });
}

export function clearMessageReaction(messageId: string): Promise<void> {
  return request<void>(`/messages/${encodeURIComponent(messageId)}/reactions`, {
    method: "DELETE",
  });
}
export async function fetchMediaBlob(
  mediaId: string,
): Promise<{ blob: Blob; filename: string; contentType: string }> {
  const headers = new Headers();
  if (authToken) headers.set("Authorization", `Bearer ${authToken}`);
  const res = await fetch(`${API_BASE_URL}/media/${encodeURIComponent(mediaId)}/download`, {
    method: "GET",
    headers,
    credentials: "include",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let message = `Download failed (${res.status})`;
    let code = "http_error";
    try {
      const data: unknown = JSON.parse(text);
      if (isErrorEnvelope(data)) {
        message = data.message;
        code = data.code;
      }
    } catch {
      // ignore
    }
    throw new ApiClientError(res.status, { code, message });
  }
  const blob = await res.blob();
  const contentType = res.headers.get("content-type") || blob.type || "application/octet-stream";
  const cd = res.headers.get("content-disposition") || "";
  const match = cd.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1] || `media-${mediaId}`;
  return { blob, filename, contentType };
}
