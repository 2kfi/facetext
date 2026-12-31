import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { ConversationDTO, MemberDTO, NoteDTO, UserDTO } from "../../../shared/api";
import {
  ApiClientError,
  bootstrapPresence,
  createConversation,
  createNote,
  deleteNote,
  getMyNote,
  getUser,
  getUserNote,
  listConversationMembers,
  listConversations,
  logout,
  searchUsers,
  setAuthToken,
} from "../api/client";
import { WsClient, isPresenceUpdate, type WsStatus } from "../api/ws";
import type { PresenceState, WsEvent } from "../../../shared/ws-events";
import { ThreadScreen } from "./ThreadScreen";

type Props = {
  user: UserDTO;
  onSignOut: () => void;
};

type Row = {
  conversation: ConversationDTO;
  members: MemberDTO[];
  myMember: MemberDTO | null;
  otherMember: MemberDTO | null;
  otherUserId: string | null;
};

const MEMBER_FETCH_LIMIT = 20;
const NOTE_USER_LIMIT = 20;
const PROFILE_FETCH_LIMIT = 20;
const SEARCH_DEBOUNCE_MS = 300;

function labelFor(
  row: Pick<Row, "conversation" | "otherMember">,
  otherUser: UserDTO | undefined,
): string {
  if (row.conversation.kind === "group") {
    return row.conversation.title?.trim() || "Group";
  }
  if (row.otherMember?.nicknameOverride?.trim()) return row.otherMember.nicknameOverride.trim();
  if (otherUser?.username) return otherUser.username;
  // Honest fallback only while the profile is pending or failed to load.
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

function UserAvatar({ user, label, large = false }: { user: UserDTO | undefined; label: string; large?: boolean }) {
  return (
    <div className={`avatar${large ? " avatar-lg" : ""}`} aria-hidden="true">
      {user?.avatarUrl ? (
        <img src={user.avatarUrl} alt="" className="avatar-img" />
      ) : (
        <span>{initials(label)}</span>
      )}
    </div>
  );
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
  const rowsRef = useRef<Row[]>([]);
  useEffect(() => { rowsRef.current = rows; }, [rows]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [myNote, setMyNote] = useState<NoteDTO | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [otherNotes, setOtherNotes] = useState<Record<string, NoteDTO | null>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("list");
  const [profiles, setProfiles] = useState<Record<string, UserDTO>>({});
  const profilesRef = useRef<Record<string, UserDTO>>({});
  const [dmQuery, setDmQuery] = useState("");
  const [dmResults, setDmResults] = useState<UserDTO[]>([]);
  const [dmSearching, setDmSearching] = useState(false);
  const [dmBusy, setDmBusy] = useState(false);
  const [dmError, setDmError] = useState<string | null>(null);
  // Real presence from WS presence:update events (Ticket 8). Keyed by conversationId -> userId.
  const [presenceByConv, setPresenceByConv] = useState<Record<string, Record<string, PresenceState>>>({});

  const ws = useMemo(() => new WsClient(), []);
  const loadInboxRef = useRef<() => Promise<void>>(async () => {});
  const selectedIdRef = useRef<string | null>(null);
  useEffect(() => { selectedIdRef.current = selectedId; }, [selectedId]);

  useEffect(() => {
    const offStatus = ws.onStatus(setWsStatus);
    const offEvent = ws.onEvent((event: WsEvent) => {
      if (isPresenceUpdate(event)) {
        setPresenceByConv((prev) => ({
          ...prev,
          [event.conversationId]: {
            ...(prev[event.conversationId] ?? {}),
            [event.userId]: event.state,
          },
        }));
        return;
      }

      // Real-time message:created updates (inbox preview/order/unread).
      if (event.type === "message:created") {
        const msg = event.message;
        const convId = msg.conversationId;
        const known = rowsRef.current.some((r) => r.conversation.id === convId);
        if (!known) {
          void loadInboxRef.current();
          return;
        }
        setRows((prev) => {
          const idx = prev.findIndex((r) => r.conversation.id === convId);
          if (idx < 0) return prev;
          const row = prev[idx];
          const lastMessageAt = msg.createdAt;
          const isOwn = msg.senderId === me.id;
          const isSelected = selectedIdRef.current === convId;
          // If viewing this conversation, mark as read locally; ThreadScreen will mark-read on server.
          const myMember = row.myMember
            ? {
                ...row.myMember,
                lastReadAt:
                  isOwn || isSelected
                    ? (row.myMember.lastReadAt && row.myMember.lastReadAt >= lastMessageAt ? row.myMember.lastReadAt : lastMessageAt)
                    : row.myMember.lastReadAt,
              }
            : row.myMember;
          const updated: Row = {
            ...row,
            conversation: {
              ...row.conversation,
              lastMessageAt,
              updatedAt: lastMessageAt > row.conversation.updatedAt ? lastMessageAt : row.conversation.updatedAt,
            },
            myMember,
          };
          const next = prev.slice();
          next.splice(idx, 1);
          next.unshift(updated);
          return next;
        });
      }
    });
    const offReconnect = ws.onReconnect(() => {
      // Resync after drop: reload inbox (and presence best-effort). ThreadScreen handles its own resync.
      void loadInboxRef.current();
      void bootstrapPresence().then((presence) => {
        if (Object.keys(presence).length > 0) {
          setPresenceByConv((prev) => {
            const next = { ...prev };
            for (const [convId, users] of Object.entries(presence)) {
              next[convId] = { ...(next[convId] ?? {}), ...users };
            }
            return next;
          });
        }
      });
    });
    ws.connect();
    return () => {
      offStatus();
      offEvent();
      offReconnect();
      ws.close();
    };
  }, [ws, me.id]);

  async function loadInbox() {
    setLoading(true);
    setLoadError(null);
    try {
      const [convosRes, noteRes, presenceSeed] = await Promise.all([
        listConversations(),
        getMyNote(),
        bootstrapPresence(),
      ]);
      if (presenceSeed && Object.keys(presenceSeed).length > 0) {
        setPresenceByConv((prev) => {
          const next = { ...prev };
          for (const [convId, users] of Object.entries(presenceSeed)) {
            next[convId] = { ...(next[convId] ?? {}), ...users };
          }
          return next;
        });
      }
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
        return {
          conversation,
          members,
          myMember,
          otherMember,
          otherUserId: otherMember?.userId ?? null,
        };
      });
      setRows(nextRows);

      // Real usernames/avatars for DM counterparts, bounded and cached so
      // refreshes and re-renders do not refetch profiles already loaded.
      const toFetchProfiles = Array.from(
        new Set(nextRows.map((r) => r.otherUserId).filter((id): id is string => Boolean(id))),
      )
        .filter((id) => !profilesRef.current[id])
        .slice(0, PROFILE_FETCH_LIMIT);
      if (toFetchProfiles.length > 0) {
        const profileResults = await Promise.allSettled(toFetchProfiles.map((id) => getUser(id)));
        const fetched: Record<string, UserDTO> = {};
        toFetchProfiles.forEach((id, i) => {
          const r = profileResults[i];
          if (r && r.status === "fulfilled") fetched[id] = r.value;
        });
        if (Object.keys(fetched).length > 0) {
          profilesRef.current = { ...profilesRef.current, ...fetched };
          setProfiles(profilesRef.current);
        }
      }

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
    loadInboxRef.current = loadInbox;
  });

  useEffect(() => {
    void loadInbox();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.id]);

  // Debounced username search for the new-DM picker. Stale responses are
  // dropped via the cancelled flag so an older query never overwrites a newer one.
  useEffect(() => {
    const query = dmQuery.trim();
    if (!query) {
      setDmResults([]);
      setDmSearching(false);
      return;
    }
    let cancelled = false;
    setDmSearching(true);
    const timer = setTimeout(() => {
      searchUsers(query)
        .then((items) => {
          if (cancelled) return;
          setDmResults(items.filter((u) => u.id !== me.id));
          setDmError(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setDmResults([]);
          setDmError(errorMessage(err));
        })
        .finally(() => {
          if (!cancelled) setDmSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [dmQuery, me.id]);

  function handleSignOut() {
    // Best-effort server logout + live-end cleanup. ThreadScreen unmount cleanup sends live:end
    // while WS is still open (child cleanup runs before parent cleanup closes WS).
    void logout().catch(() => { /* best-effort */ });
    setAuthToken(null);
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

  async function startDmWith(target: UserDTO) {
    setDmError(null);
    setDmBusy(true);
    try {
      // Cache the picked profile so the new row shows it without a refetch.
      profilesRef.current = { ...profilesRef.current, [target.id]: target };
      setProfiles(profilesRef.current);
      const res = await createConversation({ kind: "dm", participantUserId: target.id });
      setDmQuery("");
      setDmResults([]);
      await loadInbox();
      setSelectedId(res.conversation.id);
      setMobilePane("detail");
    } catch (err) {
      setDmError(errorMessage(err));
    } finally {
      setDmBusy(false);
    }
  }

  function handleStartDm(e: FormEvent) {
    e.preventDefault();
    const first = dmResults[0];
    if (!first) {
      setDmError("Search for a username, then select a person to message.");
      return;
    }
    void startDmWith(first);
  }

  function handleConversationRead(conversationId: string, lastReadAt: string) {
    setRows((prev) =>
      prev.map((r) =>
        r.conversation.id === conversationId && r.myMember
          ? { ...r, myMember: { ...r.myMember, lastReadAt } }
          : r,
      ),
    );
  }

  function rowLabel(row: Row): string {
    return labelFor(row, row.otherUserId ? profiles[row.otherUserId] : undefined);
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
            <h1 className="pane-title">Messages</h1>
            <p className="home-muted">Direct messages</p>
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
                    const name = row ? rowLabel(row) : (profiles[id]?.username ?? "Direct message");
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
                          <UserAvatar user={profiles[id]} label={name} large />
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
              <label className="field dm-field" htmlFor="dm-search">
                <span className="field-label">Search by username</span>
                <input
                  id="dm-search"
                  type="search"
                  className="field-input"
                  value={dmQuery}
                  onChange={(e) => setDmQuery(e.target.value)}
                  placeholder="Start typing a username"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby="dm-search-hint"
                />
              </label>
              <button type="submit" className="primary-button dm-submit" disabled={dmBusy}>
                {dmBusy ? "Starting..." : "Start DM"}
              </button>
            </form>
            <p className="home-muted dm-help" id="dm-search-hint">
              {dmSearching ? "Searching..." : "Select a person to open a direct message."}
            </p>
            {dmQuery.trim() && !dmSearching && dmResults.length === 0 && !dmError && (
              <p className="home-muted" role="status">No users match &ldquo;{dmQuery.trim()}&rdquo;.</p>
            )}
            {dmResults.length > 0 && (
              <ul className="user-picker-list" aria-label="Matching users">
                {dmResults.map((u) => (
                  <li key={u.id}>
                    <button
                      type="button"
                      className="user-picker-row"
                      onClick={() => void startDmWith(u)}
                      disabled={dmBusy}
                      aria-label={`Start direct message with ${u.username}`}
                    >
                      <UserAvatar user={u} label={u.username} />
                      <span className="user-picker-name">{u.username}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {dmError && <p className="field-error" role="alert">{dmError}</p>}
          </div>

          <div className="conversations-section" aria-labelledby="conversations-title">
            <div className="section-row">
              <h2 id="conversations-title" className="section-title">Messages</h2>
              <span className="home-muted">{rows.length}</span>
            </div>

            {loading && <p className="home-muted">Loading conversations...</p>}
            {loadError && <p className="field-error" role="alert">{loadError}</p>}
            {!loading && !loadError && rows.length === 0 && (
              <p className="home-muted empty-state">No conversations yet. Search for a username above to start a DM.</p>
            )}

            <ul className="conversation-list">
              {rows.map((row) => {
                const selectedRow = row.conversation.id === selectedId;
                const unread = isUnread(row);
                const when = formatTime(row.conversation.lastMessageAt);
                const label = rowLabel(row);
                const otherUser = row.otherUserId ? profiles[row.otherUserId] : undefined;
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
                      <UserAvatar user={otherUser} label={label} />
                      <div className="conversation-main">
                        <div className="conversation-top">
                          <span className={`conversation-name ${unread ? "unread" : ""}`}>
                            {label}
                          </span>
                          <span className="conversation-time">{when}</span>
                        </div>
                        <div className="conversation-bottom">
                          <span className="conversation-preview">
                            {row.conversation.kind === "group"
                              ? "Group"
                              : otherUser?.username
                                ? `@${otherUser.username}`
                                : "Direct message"}
                            {row.otherMember?.nicknameOverride ? ` · nickname set` : ""}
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
          {selected ? (
            <ThreadScreen
              key={selected.conversation.id}
              me={me}
              conversation={selected.conversation}
              members={selected.members}
              otherUser={selected.otherUserId ? profiles[selected.otherUserId] : undefined}
              label={rowLabel(selected)}
              onBack={() => setMobilePane("list")}
              onConversationRead={handleConversationRead}
              ws={ws}
              peerUserId={selected.otherUserId}
              peerPresent={(() => {
                if (!selected.otherUserId) return false;
                const st = presenceByConv[selected.conversation.id]?.[selected.otherUserId];
                // Unknown presence: don't block Live (best-effort). Explicit offline blocks.
                return st !== "offline";
              })()}
              groupPeerUserIds={selected.members.map((m) => m.userId).filter((id) => id !== me.id)}
              onlinePeerUserIds={(() => {
                const known = presenceByConv[selected.conversation.id] ?? {};
                const ids = selected.members.map((m) => m.userId).filter((id) => id !== me.id);
                // Include peers known online or unknown (don't block Live on unknown presence).
                return ids.filter((id) => known[id] !== "offline");
              })()}
            />
          ) : (
            <>
              <div className="detail-header">
                <div>
                  <h2 className="pane-title detail-title">Select a conversation</h2>
                  <p className="home-muted">Pick a conversation from the inbox.</p>
                </div>
              </div>
              <div className="detail-empty">
                <p className="home-muted">No conversation selected.</p>
              </div>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
