import type { MessageDTO } from "../../../shared/api";

export type ThreadTheme =
  | "default"
  | "mint"
  | "sunset"
  | "slate"
  | "lavender"
  | "ocean"
  | "rose"
  | "midnight";

export const THREAD_THEMES: { id: ThreadTheme; label: string }[] = [
  { id: "default", label: "Default" },
  { id: "mint", label: "Mint" },
  { id: "sunset", label: "Sunset" },
  { id: "slate", label: "Slate" },
  { id: "lavender", label: "Lavender" },
  { id: "ocean", label: "Ocean" },
  { id: "rose", label: "Rose" },
  { id: "midnight", label: "Midnight" },
];

const THEME_IDS = new Set<string>(THREAD_THEMES.map((t) => t.id));

export function threadThemeStorageKey(conversationId: string): string {
  return `facetext.threadTheme.${conversationId}`;
}

export function loadThreadTheme(conversationId: string): ThreadTheme {
  try {
    const v = localStorage.getItem(threadThemeStorageKey(conversationId));
    if (v && THEME_IDS.has(v)) return v as ThreadTheme;
  } catch {
    // localStorage unavailable; fall back to default.
  }
  return "default";
}

export function saveThreadTheme(conversationId: string, theme: ThreadTheme): void {
  try {
    localStorage.setItem(threadThemeStorageKey(conversationId), theme);
  } catch {
    // localStorage unavailable; theme remains in-memory only.
  }
}

/** API returns newest-first; thread renders oldest-first. */
export function normalizeMessagePage(itemsNewestFirst: MessageDTO[]): MessageDTO[] {
  return [...itemsNewestFirst].reverse();
}

function messageSort(a: MessageDTO, b: MessageDTO): number {
  const t = a.createdAt.localeCompare(b.createdAt);
  if (t !== 0) return t;
  return a.id.localeCompare(b.id);
}

/** Merge messages and dedupe by id, returning oldest-first sorted array. */
export function mergeMessages(existing: MessageDTO[], incoming: MessageDTO[]): MessageDTO[] {
  const byId = new Map<string, MessageDTO>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return Array.from(byId.values()).sort(messageSort);
}

export function formatMessageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}
