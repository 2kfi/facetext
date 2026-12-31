import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ConversationDTO, MemberDTO, MessageDTO, UserDTO } from "../../../shared/api";
import { ApiClientError, listMessages, markConversationRead, sendMessage } from "../api/client";
import {
  THREAD_THEMES,
  formatMessageTime,
  loadThreadTheme,
  mergeMessages,
  normalizeMessagePage,
  saveThreadTheme,
  type ThreadTheme,
} from "./threadUtils";

type Props = {
  me: UserDTO;
  conversation: ConversationDTO;
  members: MemberDTO[];
  otherUser?: UserDTO;
  label: string;
  onBack: () => void;
  onConversationRead: (conversationId: string, lastReadAt: string) => void;
};

function initials(label: string): string {
  const parts = label.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts[1]?.[0] ?? parts[0]?.[1] ?? "";
  return (first + second).toUpperCase();
}

function Avatar({ user, label, large = false }: { user: UserDTO | undefined; label: string; large?: boolean }) {
  return (
    <div className={`avatar${large ? " avatar-lg" : ""}`} aria-hidden="true">
      {user?.avatarUrl ? <img src={user.avatarUrl} alt="" className="avatar-img" /> : <span>{initials(label)}</span>}
    </div>
  );
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) return err.message;
  if (err instanceof Error) return err.message;
  return "Something went wrong.";
}

export function ThreadScreen({
  me,
  conversation,
  members,
  otherUser,
  label,
  onBack,
  onConversationRead,
}: Props) {
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThreadTheme>(() => loadThreadTheme(conversation.id));
  const listRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const shouldStickToBottomRef = useRef(true);

  const memberNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members) {
      if (m.nicknameOverride?.trim()) map.set(m.userId, m.nicknameOverride.trim());
    }
    if (otherUser) map.set(otherUser.id, otherUser.username);
    map.set(me.id, me.username);
    return map;
  }, [members, otherUser, me.id, me.username]);

  const messageById = useMemo(() => {
    const map = new Map<string, MessageDTO>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  const replyTarget = replyToId ? messageById.get(replyToId) ?? null : null;

  useEffect(() => {
    setTheme(loadThreadTheme(conversation.id));
    setDraft("");
    setSendError(null);
    setReplyToId(null);
    setMessages([]);
    setNextCursor(null);
    setLoadError(null);
    shouldStickToBottomRef.current = true;

    let cancelled = false;
    setLoading(true);

    async function load() {
      try {
        const page = await listMessages(conversation.id, { limit: 50 });
        if (cancelled) return;
        setMessages(normalizeMessagePage(page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        if (cancelled) return;
        setLoadError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }

      // Mark read on open/select; keep simple and non-blocking for the message view.
      try {
        const res = await markConversationRead(conversation.id, {});
        if (!cancelled) onConversationRead(conversation.id, res.member.lastReadAt ?? new Date().toISOString());
      } catch {
        // Read marker is best-effort; thread remains usable.
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [conversation.id, onConversationRead]);

  useEffect(() => {
    if (shouldStickToBottomRef.current) {
      endRef.current?.scrollIntoView({ block: "end" });
    }
  }, [messages, loading]);

  function onThemeSelect(next: ThreadTheme) {
    setTheme(next);
    saveThreadTheme(conversation.id, next);
  }

  async function loadOlder() {
    if (!nextCursor || loadingOlder) return;
    const el = listRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    setLoadingOlder(true);
    try {
      const page = await listMessages(conversation.id, { cursor: nextCursor, limit: 50 });
      setMessages((prev) => mergeMessages(prev, normalizeMessagePage(page.items)));
      setNextCursor(page.nextCursor);
      // Preserve viewport position after prepending older messages.
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - prevHeight;
      });
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function handleSend() {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setSendError(null);
    const clientMessageId = crypto.randomUUID();
    try {
      const msg = await sendMessage({
        conversationId: conversation.id,
        clientMessageId,
        body,
        replyToMessageId: replyToId,
      });
      setMessages((prev) => mergeMessages(prev, [msg]));
      setDraft("");
      setReplyToId(null);
      shouldStickToBottomRef.current = true;
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    } catch (err) {
      // Keep draft + reply target so the user can retry.
      setSendError(errorMessage(err));
    } finally {
      setSending(false);
      composerRef.current?.focus();
    }
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  }

  function startReply(message: MessageDTO) {
    setReplyToId(message.id);
    setSendError(null);
    composerRef.current?.focus();
  }

  const headerNote =
    conversation.kind === "group"
      ? "Group conversation"
      : otherUser
        ? `@${otherUser.username}`
        : "Direct message";

  return (
    <>
      <div className="detail-header thread-header">
        <button type="button" className="secondary-button back-button" onClick={onBack}>
          Back
        </button>
        <Avatar user={conversation.kind === "dm" ? otherUser : undefined} label={label} />
        <div className="thread-header-main">
          <h2 className="pane-title detail-title">{label}</h2>
          <p className="home-muted thread-subtitle">{headerNote}</p>
        </div>
        <label className="thread-theme-picker">
          <span className="sr-only">Conversation theme</span>
          <select
            className="thread-theme-select"
            value={theme}
            onChange={(e) => onThemeSelect(e.target.value as ThreadTheme)}
            aria-label="Conversation theme"
          >
            {THREAD_THEMES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className={`thread-shell theme-${theme}`} data-testid="thread-shell">
        <div className="thread-meta-row">
          <p className="home-muted thread-meta-text">
            {/* Presence is intentionally not fabricated (no live presence source wired here). */}
            {conversation.kind === "group" ? `${Math.max(members.length, 1)} members` : "Messages"}
          </p>
        </div>

        <div className="thread-messages" ref={listRef} aria-label="Messages" aria-live="polite">
          {nextCursor && (
            <div className="thread-load-older">
              <button
                type="button"
                className="secondary-button thread-load-older-button"
                onClick={() => void loadOlder()}
                disabled={loadingOlder}
              >
                {loadingOlder ? "Loading..." : "Load older messages"}
              </button>
            </div>
          )}

          {loading && <p className="home-muted thread-status">Loading messages...</p>}
          {loadError && <p className="field-error thread-status" role="alert">{loadError}</p>}
          {!loading && !loadError && messages.length === 0 && (
            <p className="home-muted thread-status">No messages yet. Say hello.</p>
          )}

          {messages.map((msg) => {
            const own = msg.senderId === me.id;
            const senderName = own ? "You" : memberNames.get(msg.senderId) ?? "Member";
            const replied = msg.replyToMessageId ? messageById.get(msg.replyToMessageId) : null;
            return (
              <div key={msg.id} className={`message-row ${own ? "own" : "other"}`}>
                <div className={`message-bubble ${own ? "own" : "other"}`}>
                  {!own && conversation.kind === "group" && (
                    <p className="message-sender">{senderName}</p>
                  )}
                  {msg.replyToMessageId && (
                    <div className="message-reply-quote" aria-label="Replying to message">
                      <p className="message-reply-quote-label">
                        {replied ? (replied.senderId === me.id ? "You" : memberNames.get(replied.senderId) ?? "Member") : "Original message"}
                      </p>
                      <p className="message-reply-quote-body">
                        {replied ? (replied.body?.trim() || "(media)") : "Not loaded in this view."}
                      </p>
                    </div>
                  )}
                  <p className="message-body">{msg.body?.trim() || "(media)"}</p>
                  <div className="message-meta">
                    <span className="message-time">{formatMessageTime(msg.createdAt)}</span>
                    <button
                      type="button"
                      className="message-reply-action"
                      onClick={() => startReply(msg)}
                      aria-label={`Reply to ${own ? "your" : senderName} message`}
                    >
                      Reply
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          <div ref={endRef} />
        </div>

        <div className="thread-composer">
          {replyTarget && (
            <div className="reply-chip" aria-label="Replying">
              <div className="reply-chip-main">
                <p className="reply-chip-label">
                  Replying to {replyTarget.senderId === me.id ? "yourself" : memberNames.get(replyTarget.senderId) ?? "message"}
                </p>
                <p className="reply-chip-body">{replyTarget.body?.trim() || "(media)"}</p>
              </div>
              <button
                type="button"
                className="reply-chip-dismiss"
                onClick={() => setReplyToId(null)}
                aria-label="Cancel reply"
              >
                Cancel
              </button>
            </div>
          )}

          {sendError && <p className="field-error" role="alert">{sendError}</p>}

          <div className="composer-row">
            <label className="sr-only" htmlFor={`composer-${conversation.id}`}>Message</label>
            <textarea
              id={`composer-${conversation.id}`}
              ref={composerRef}
              className="field-input composer-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onComposerKeyDown}
              placeholder="Message..."
              rows={1}
              maxLength={4000}
            />
            <button
              type="button"
              className="primary-button composer-send"
              onClick={() => void handleSend()}
              disabled={sending || !draft.trim()}
            >
              {sending ? "Sending..." : "Send"}
            </button>
          </div>
          <p className="home-muted composer-hint">Enter to send, Shift+Enter for a new line.</p>
        </div>
      </div>
    </>
  );
}
