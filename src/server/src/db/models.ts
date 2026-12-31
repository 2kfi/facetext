export type MediaStatus = "pending" | "ready" | "deleted";
export type ConversationKind = "dm" | "group";

export interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  display_name: string | null;
  avatar_media_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuthSessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  created_at: string;
  revoked_at: string | null;
}

export interface ConversationRow {
  id: string;
  kind: ConversationKind;
  title: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ConversationMemberRow {
  conversation_id: string;
  user_id: string;
  role: string;
  nickname_override: string | null;
  last_read_at: string | null;
  joined_at: string;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  client_message_id: string;
  kind: string;
  body: string | null;
  media_id: string | null;
  reply_to_message_id: string | null;
  created_at: string;
}

export interface NoteRow {
  id: string;
  user_id: string;
  body: string;
  expires_at: string;
  created_at: string;
}

export interface MediaAssetRow {
  id: string;
  owner_id: string;
  kind: string;
  mime_type: string;
  size_bytes: number;
  storage_key: string;
  status: MediaStatus;
  created_at: string;
  updated_at: string;
}
