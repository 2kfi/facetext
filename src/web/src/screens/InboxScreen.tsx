import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { ConversationDTO, MemberDTO, NoteDTO, UserDTO } from "../../../shared/api";
import {
  ApiClientError,
  createConversation,
  createNote,
  deleteNote,
  getMyNote,
  getUserNote,
  listConversationMembers,
  listConversations,
  setAuthToken,
} from "../api/client";
import { WsClient, isPresenceUpdate, type WsStatus } from "../api/ws";

type Props = {
  user: UserDTO;
  onSignOut: () => void;
};

type Row = {
  conversation: ConversationDTO;
  members: MemberDTO[];
  myMember: MemberDTO | null;
  otherMember: MemberDTO | null;
  label: string;
  otherUserId: string | null;
};

const MEMBER_FETCH_LIMIT = 20;
const NOTE_USER_LIMIT = 20;

function shortId(id: string): string {
  return id.slice(0, 8);
}

function labelFor(row: Pick<Row, "conversation" | "otherMember">, meId: string): string {
  if (row.conversation.kind === "group") {
    return row.conversation.title?.trim() || "Group";
  }
  if (row.otherMember?.nicknameOverride?.trim()) return row.otherMember.nicknameOverride.trim();
  if (row.otherMember?.userId && row.otherMember.userId !== meId) {
    // No username endpoint exists; show an honest fallback (not a fake username).
    return `Direct message`;
  }
  return "Direct message";
}

function initials(label: string): string {
  const parts = label.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts[1]?.[0] ?? parts[0]?.[1] ?? "";
  return (first + second).toUpperCase();
}

function formatTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function isUnread(row: Row): boolean {
  const last = row.conversation.lastMessageAt;
  if (!last) return false;
  const read = row.myMember?.lastReadAt;
  if (!read) return true;
  return new Date(last).getTime() > new Date(read).getTime();
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) return err.message;
  if (err instanceof Error) return err.message;
  return "Something went wrong.";
}

export function InboxScreen({ user, onSignOut }: Props) {
  const [wsStatus, setWsStatus] = useState<WsStatus>("idle");
  const [me] = useState<UserDTO>(user);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [myNote, setMyNote] = useState<NoteDTO | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [otherNotes, setOtherNotes] = useState<Record<string, NoteDTO | null>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("list");
  const [dmUserId, setDmUserId] = useState("");
  const [dmUsername, setDmUsername] = useState("");
  const [dmBusy, setDmBusy] = useState(false);
  const [dmError, setDmError] = useState<string | null>(null);
  const [dmNotice, setDmNotice] = useState<string | null>(null);

  const ws = useMemo(() => new WsClient(), []);

  useEffect(() => {
    const offStatus = ws.onStatus(setWsStatus);
    const offEvent = ws.onEvent((event) => {
      if (isPresenceUpdate(event)) {
        // Presence is shown by WS status/connection; per-user presence is ticket 8 data.
        void event;
      }
    });
    ws.connect();
    return () => {
      offStatus();
      offEvent();
      ws.close();
    };
  }, [ws]);

  async function loadInbox() {
    setLoading(true);
    setLoadError(null);
    try {
      const [convosRes, noteRes] = await Promise.all([listConversations(), getMyNote()]);
      const conversations = [...convosRes.items].sort((a, b) => {
        const at = a.lastMessageAt ?? a.updatedAt;
        const bt = b.lastMessageAt ?? b.updatedAt;
        return new Date(bt).getTime() - new Date(at).getTime();
      });
      setMyNote(noteRes.note);

      const toFetch = conversations.slice(0, MEMBER_FETCH_LIMIT);
      const memberResults = await Promise.allSettled(
        toFetch.map((c) => listConversationMembers(c.id)),
      );
      const memberMap = new Map<string, MemberDTO[]>();
      toFetch.forEach((c, i) => {
        const r = memberResults[i];
        if (r && r.status === "fulfilled") memberMap.set(c.id, r.value.items);
      });

      const nextRows: Row[] = conversations.map((conversation) => {
        const members = memberMap.get(conversation.id) ?? [];
        const myMember = members.find((m) => m.userId === me.id) ?? null;
        const otherMember =
          conversation.kind === "dm" ? members.find((m) => m.userId !== me.id) ?? null : null;
        const rowBase = { conversation, otherMember };
        return {
          conversation,
          members,
          myMember,
          otherMember,
          label: labelFor(rowBase, me.id),
          otherUserId: otherMember?.userId ?? null,
        };
      });
      setRows(nextRows);

      const otherIds = Array.from(
        new Set(nextRows.map((r) => r.otherUserId).filter((id): id is string => Boolean(id))),
      ).slice(0, NOTE_USER_LIMIT);
      if (otherIds.length > 0) {
        const noteResults = await Promise.allSettled(otherIds.map((id) => getUserNote(id)));
        const map: Record<string, NoteDTO | null> = {};
        otherIds.forEach((id, i) => {
          const r = noteResults[i];
          map[id] = r && r.status === "fulfilled" ? r.value.note : null;
        });
        setOtherNotes(map);
      } else {
        setOtherNotes({});
      }
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadInbox();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.id]);

  function handleSignOut() {
    setAuthToken(null);
    ws.close();
    onSignOut();
  }

  async function handleSaveNote(e: FormEvent) {
    e.preventDefault();
    const text = noteDraft.trim();
    if (!text) {
      setNoteError("Write a note first.");
      return;
    }
    setNoteBusy(true);
    setNoteError(null);
    try {
      const res = await createNote({ text });
      setMyNote(res.note);
      setNoteDraft("");
    } catch (err) {
      setNoteError(errorMessage(err));
    } finally {
      setNoteBusy(false);
    }
  }

  async function handleDeleteNote() {
    if (!myNote) return;
    setNoteBusy(true);
    setNoteError(null);
    try {
      await deleteNote(myNote.id);
      setMyNote(null);
    } catch (err) {
      setNoteError(errorMessage(err));
    } finally {
      setNoteBusy(false);
    }
  }

  async function handleStartDm(e: FormEvent) {
    e.preventDefault();
    setDmError(null);
    setDmNotice(null);
    const userId = dmUserId.trim();
    const username = dmUsername.trim();
    if (!userId) {
      // No user-search endpoint exists on server; be explicit instead of faking lookup.
      if (username) {
        setDmNotice(
          "Username lookup is not available yet (missing GET /users?username= on server). Enter the person's user ID to start a DM now.",
        );
      } else {
        setDmError("Enter a user ID to start a DM.");
      }
      return;
    }
    setDmBusy(true);
    try {
      const res = await createConversation({ kind: "dm", participantUserId: userId });
      setDmUserId("");
      setDmUsername("");
      await loadInbox();
      setSelectedId(res.conversation.id);
      setMobilePane("detail");
    } catch (err) {
      setDmError(errorMessage(err));
    } finally {
      setDmBusy(false);
    }
  }

  const selected = rows.find((r) => r.conversation.id === selectedId) ?? null;

  const noteUsers = rows
    .map((r) => r.otherUserId)
    .filter((id): id is string => Boolean(id))
    .filter((id, i, arr) => arr.indexOf(id) === i)
    .slice(0, NOTE_USER_LIMIT);

  return (
    <main className="inbox-page">
      <header className="inbox-topbar">
        <div>
          <p className="auth-brand">FaceText</p>
          <p className="home-subtitle">
            Signed in as <strong>{me.username}</strong>
          </p>
        </div>
        <div className="home-header-actions">
          <span className={`status-pill status-${wsStatus}`} aria-label={`WebSocket ${wsStatus}`}>
            WS: {wsStatus}
          </span>
          <button type="button" className="secondary-button" onClick={() => void loadInbox()}>
            Refresh
          </button>
          <button type="button" className="secondary-button" onClick={handleSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <div className={`inbox-shell ${mobilePane === "detail" ? "mobile-detail" : "mobile-list"}`}>
        <section className="inbox-pane inbox-list-pane" aria-label="Inbox">
          <div className="pane-header">
            <h1 className="pane-title">Inbox</h1>
            <p className="home-muted">Notes and conversations.</p>
          </div>

          <div className="notes-section" aria-labelledby="notes-title">
            <div className="section-row">
              <h2 id="notes-title" className="section-title">Notes</h2>
              <span className="home-muted">Visible for 24 hours</span>
            </div>

            <div className="notes-row">
              <div className="note-card note-card-me">
                <div className="note-avatar-wrap">
                  <div className="avatar avatar-lg" aria-hidden="true">
                    {me.avatarUrl ? (
                      <img src={me.avatarUrl} alt="" className="avatar-img" />
                    ) : (
                      <span>{initials(me.username)}</span>
                    )}
                  </div>
                  <div className="note-bubble" aria-label="Your note">
                    {myNote ? myNote.text : "Share a note..."}
                  </div>
                </div>
                <p className="note-name">Your note</p>
                {myNote ? (
                  <div className="note-meta">
                    <span className="home-muted">Expires {formatTime(myNote.expiresAt)}</span>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => void handleDeleteNote()}
                      disabled={noteBusy}
                    >
                      Delete
                    </button>
                  </div>
                ) : (
                  <form className="note-compose" onSubmit={handleSaveNote}>
                    <label className="sr-only" htmlFor="note-input">Note text</label>
                    <input
                      id="note-input"
                      className="field-input note-input"
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder="Write a short note"
                      maxLength={280}
                    />
                    <button type="submit" className="primary-button note-send" disabled={noteBusy}>
                      {noteBusy ? "Saving..." : "Post"}
                    </button>
                  </form>
                )}
                {noteError && <p className="field-error" role="alert">{noteError}</p>}
              </div>
              <div className="notes-others" aria-label="Notes from people you message">
                {noteUsers.length === 0 ? (
                  <p className="home-muted notes-empty">Notes from people in your conversations appear here.</p>
                ) : (
                  noteUsers.map((id) => {
                    const note = otherNotes[id];
                    const row = rows.find((r) => r.otherUserId === id);
                    const name = row?.label ?? `User ${shortId(id)}`;
                    return (
                      <button
                        key={id}
                        type="button"
                        className="note-card note-card-button"
                        onClick={() => {
                          if (row) {
                            setSelectedId(row.conversation.id);
                            setMobilePane("detail");
                          }
                        }}
                        aria-label={row ? `Open conversation with ${name}` : name}
                      >
                        <div className="note-avatar-wrap">
                          <div className="avatar avatar-lg" aria-hidden="true">
                            <span>{initials(name)}</span>
                          </div>
                          <div className={`note-bubble ${note ? "" : "note-bubble-empty"}`}>
                            {note ? note.text : "No note"}
                          </div>
                        </div>
                        <p className="note-name" title={name}>{name}</p>
                        {note && <p className="note-expiry">Expires {formatTime(note.expiresAt)}</p>}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          <div className="dm-section" aria-labelledby="dm-title">
            <div className="section-row">
              <h2 id="dm-title" className="section-title">New message</h2>
            </div>
            <form className="dm-form" onSubmit={handleStartDm}>
              <label className="field dm-field">
                <span className="field-label">Username (lookup unavailable)</span>
                <input
                  className="field-input"
                  value={dmUsername}
                  onChange={(e) => setDmUsername(e.target.value)}
                  placeholder="Username"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </label>
              <label className="field dm-field">
                <span className="field-label">User ID</span>
                <input
                  className="field-input"
                  value={dmUserId}
                  onChange={(e) => setDmUserId(e.target.value)}
                  placeholder="Paste user UUID"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </label>
              <button type="submit" className="primary-button dm-submit" disabled={dmBusy}>
                {dmBusy ? "Starting..." : "Start DM"}
              </button>
            </form>
            {dmNotice && <p className="notice" role="status">{dmNotice}</p>}
            {dmError && <p className="field-error" role="alert">{dmError}</p>}
            <p className="home-muted dm-help">
              Username search needs a server endpoint (GET /users?username=). Until then, start a DM with a user ID.
            </p>
          </div>

          <div className="conversations-section" aria-labelledby="conversations-title">
            <div className="section-row">
              <h2 id="conversations-title" className="section-title">Messages</h2>
              <span className="home-muted">{rows.length}</span>
            </div>

            {loading && <p className="home-muted">Loading conversations...</p>}
            {loadError && <p className="field-error" role="alert">{loadError}</p>}
            {!loading && !loadError && rows.length === 0 && (
              <p className="home-muted empty-state">No conversations yet. Start a DM with a user ID.</p>
            )}

            <ul className="conversation-list">
              {rows.map((row) => {
                const selectedRow = row.conversation.id === selectedId;
                const unread = isUnread(row);
                const when = formatTime(row.conversation.lastMessageAt);
                return (
                  <li key={row.conversation.id}>
                    <button
                      type="button"
                      className={`conversation-row ${selectedRow ? "selected" : ""}`}
                      onClick={() => {
                        setSelectedId(row.conversation.id);
                        setMobilePane("detail");
                      }}
                      aria-current={selectedRow ? "true" : undefined}
                    >
                      <div className="avatar" aria-hidden="true">
                        <span>{initials(row.label)}</span>
                      </div>
                      <div className="conversation-main">
                        <div className="conversation-top">
                          <span className={`conversation-name ${unread ? "unread" : ""}`}>
                            {row.label}
                          </span>
                          <span className="conversation-time">{when}</span>
                        </div>
                        <div className="conversation-bottom">
                          <span className="conversation-preview">
                            {row.conversation.kind === "group" ? "Group" : "Direct message"}
                            {row.otherMember?.nicknameOverride ? ` · nickname set` : ""}
                            {row.otherUserId ? ` · ${shortId(row.otherUserId)}` : ""}
                          </span>
                          {unread && <span className="unread-dot" aria-label="Unread activity"></span>}
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        <section className="inbox-pane inbox-detail-pane" aria-label="Conversation">
          <div className="detail-header">
            {mobilePane === "detail" && (
              <button
                type="button"
                className="secondary-button back-button"
                onClick={() => setMobilePane("list")}
              >
                Back
              </button>
            )}
            <div>
              <h2 className="pane-title detail-title">
                {selected ? selected.label : "Select a conversation"}
              </h2>
              <p className="home-muted">
                {selected
                  ? selected.conversation.kind === "group"
                    ? "Group conversation"
                    : "Direct message"
                  : "Pick a conversation from the inbox."}
              </p>
            </div>
          </div>

          {selected ? (
            <div className="detail-body">
              <div className="detail-card">
                <div className="detail-row">
                  <div className="avatar avatar-lg" aria-hidden="true">
                    <span>{initials(selected.label)}</span>
                  </div>
                  <div>
                    <p className="detail-name">{selected.label}</p>
                    <p className="home-muted">
                      {selected.otherUserId
                        ? `User ID: ${selected.otherUserId}`
                        : `Conversation ID: ${selected.conversation.id}`}
                    </p>
                  </div>
                </div>
                <dl className="meta-list detail-meta">
                  <div>
                    <dt>Last activity</dt>
                    <dd>{selected.conversation.lastMessageAt ? new Date(selected.conversation.lastMessageAt).toLocaleString() : "No messages yet"}</dd>
                  </div>
                  <div>
                    <dt>Read marker</dt>
                    <dd>{selected.myMember?.lastReadAt ? new Date(selected.myMember.lastReadAt).toLocaleString() : "Not read yet"}</dd>
                  </div>
                  <div>
                    <dt>Members loaded</dt>
                    <dd>{selected.members.length || "Not loaded (outside fetch limit)"}</dd>
                  </div>
                </dl>
                <p className="notice">
                  Thread view and composer are Ticket 13. This pane confirms selection and loaded conversation data.
                </p>
              </div>
            </div>
          ) : (
            <div className="detail-empty">
              <p className="home-muted">No conversation selected.</p>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
