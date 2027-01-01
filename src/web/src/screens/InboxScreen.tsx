import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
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
import { SettingsScreen } from "./SettingsScreen";
import type { ThemeMode } from "../App";

type Props = {
  user: UserDTO;
  onSignOut: () => void;
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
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

function Avatar({ user, label, className = "thread-avatar" }: { user: UserDTO | undefined; label: string; className?: string }) {
  return (
    <div className={className} aria-hidden="true">
      {user?.avatarUrl ? <img src={user.avatarUrl} alt="" /> : <span>{initials(label)}</span>}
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

export function InboxScreen({ user, onSignOut, theme, onThemeChange }: Props) {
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
  const [presenceByConv, setPresenceByConv] = useState<Record<string, Record<string, PresenceState>>>({});
  const [showSettings, setShowSettings] = useState(false);
  const [showNewDm, setShowNewDm] = useState(false);
  const [navDir, setNavDir] = useState<"forward" | "back">("forward");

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

  useEffect(() => { loadInboxRef.current = loadInbox; });
  useEffect(() => { void loadInbox(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [me.id]);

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
    void logout().catch(() => { /* best-effort */ });
    setAuthToken(null);
    onSignOut();
  }

  async function handleSaveNote(e: FormEvent) {
    e.preventDefault();
    const text = noteDraft.trim();
    if (!text) { setNoteError("Write a note first."); return; }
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
      profilesRef.current = { ...profilesRef.current, [target.id]: target };
      setProfiles(profilesRef.current);
      const res = await createConversation({ kind: "dm", participantUserId: target.id });
      setDmQuery("");
      setDmResults([]);
      await loadInbox();
      setNavDir("forward");
      setSelectedId(res.conversation.id);
      setMobilePane("detail");
      setShowNewDm(false);
      setShowSettings(false);
    } catch (err) {
      setDmError(errorMessage(err));
    } finally {
      setDmBusy(false);
    }
  }

  const handleConversationRead = useCallback((conversationId: string, lastReadAt: string) => {
    setRows((prev) =>
      prev.map((r) =>
        r.conversation.id === conversationId && r.myMember
          ? { ...r, myMember: { ...r.myMember, lastReadAt } }
          : r,
      ),
    );
  }, []);

  function rowLabel(row: Row): string {
    return labelFor(row, row.otherUserId ? profiles[row.otherUserId] : undefined);
  }

  const selected = rows.find((r) => r.conversation.id === selectedId) ?? null;

  const threadListRef = useRef<HTMLDivElement | null>(null);
  const prevRowTops = useRef<Map<string, number>>(new Map());
  useLayoutEffect(() => {
    const el = threadListRef.current;
    if (!el) return;
    const items = Array.from(el.querySelectorAll<HTMLElement>("[data-conv-id]"));
    const next = new Map<string, number>();
    for (const it of items) {
      const id = it.dataset.convId;
      if (!id) continue;
      const top = it.getBoundingClientRect().top;
      next.set(id, top);
      const prev = prevRowTops.current.get(id);
      if (prev !== undefined) {
        const delta = prev - top;
        if (Math.abs(delta) > 1) {
          it.animate(
            [{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }],
            { duration: 220, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
          );
        }
      }
    }
    prevRowTops.current = next;
  }, [rows]);

  const noteUsers = rows
    .map((r) => r.otherUserId)
    .filter((id): id is string => Boolean(id))
    .filter((id, i, arr) => arr.indexOf(id) === i)
    .slice(0, NOTE_USER_LIMIT);

  return (
    <div className={`app-shell ${showSettings ? "settings-mode" : ""} ${mobilePane === "list" ? "show-list" : "show-detail"}`}>
      <aside className="nav-rail" aria-label="Main navigation">
        <div className="nav-rail-top">
          <button type="button" className="nav-brand" aria-label="FaceText home" onClick={() => { setNavDir("back"); setShowSettings(false); setMobilePane("list"); }}>
            <span className="material-symbols-outlined filled" style={{ fontSize: 22 }}>videocam</span>
          </button>
          <nav className="nav-group" aria-label="Primary">
            <button type="button" className={`nav-btn ${!showSettings ? "active" : ""}`} aria-label="Messages" aria-current={!showSettings ? "page" : undefined} title="Messages" onClick={() => { setNavDir("back"); setShowSettings(false); setMobilePane("list"); }}>
              <span className={`material-symbols-outlined ${!showSettings ? "filled" : ""}`}>chat_bubble</span>
              <span className="nav-btn-label">Messages</span>
            </button>
            <button type="button" className={`nav-btn ${showSettings ? "active" : ""}`} aria-label="Settings" aria-current={showSettings ? "page" : undefined} title="Settings" onClick={() => { setNavDir("forward"); setShowSettings(true); }}>
              <span className={`material-symbols-outlined ${showSettings ? "filled" : ""}`}>settings</span>
              <span className="nav-btn-label">Settings</span>
            </button>
          </nav>
        </div>
        <button type="button" className="nav-avatar-btn" aria-label="Open settings" onClick={() => { setNavDir("forward"); setShowSettings(true); }} title={me.username}>
          {me.avatarUrl ? <img src={me.avatarUrl} alt="" /> : <span className="nav-avatar-fallback">{initials(me.username)}</span>}
        </button>
      </aside>

      {showSettings ? (
        <div className={`route-surface ${navDir === "back" ? "slide-back" : "slide-forward"}`} key="settings">
          <SettingsScreen
            user={me}
            theme={theme}
            onThemeChange={onThemeChange}
            onBack={() => { setNavDir("back"); setShowSettings(false); }}
            onSignOut={handleSignOut}
          />
        </div>
      ) : (
        <>
          <section className="inbox-pane" aria-label="Conversations">
            <header className="inbox-pane-header">
              <div>
                <h1 className="inbox-pane-title">
                  {me.username}
                  <span className="material-symbols-outlined" style={{ fontSize: 18, color: "var(--text-muted)" }} aria-hidden="true">keyboard_arrow_down</span>
                </h1>
                <p className="home-muted" style={{ marginTop: 2 }}>WS: {wsStatus}</p>
              </div>
              <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <button type="button" className="inbox-icon-btn" aria-label="Refresh" title="Refresh" onClick={() => void loadInbox()}>
                  <span className="material-symbols-outlined" style={{ fontSize: 20 }}>refresh</span>
                  <span className="inbox-icon-btn-label">Refresh</span>
                </button>
                <button type="button" className="inbox-icon-btn" aria-label="New message" title="New message" onClick={() => setShowNewDm((v) => !v)}>
                  <span className="material-symbols-outlined" style={{ fontSize: 20 }}>edit_square</span>
                  <span className="inbox-icon-btn-label">New message</span>
                </button>
              </div>
            </header>

            <div className="inbox-search">
              <div className="search-wrap">
                <span className="material-symbols-outlined search-icon" aria-hidden="true">search</span>
                <input
                  type="search"
                  className="search-input"
                  placeholder="Search people or chats"
                  value={dmQuery}
                  onChange={(e) => { setDmQuery(e.target.value); setShowNewDm(true); }}
                  aria-label="Search by username"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
            </div>

            <div className="notes-row" aria-label="Notes">
              <div className="note-item">
                <div className={`note-bubble-pill ${myNote ? "has-note" : ""}`} title={myNote?.text ?? "Add a note"}>
                  {myNote ? myNote.text : "Note..."}
                </div>
                <div className="note-avatar">
                  {me.avatarUrl ? <img src={me.avatarUrl} alt="" /> : <span>{initials(me.username)}</span>}
                </div>
                <span className="note-name">You</span>
              </div>
              {noteUsers.map((id) => {
                const note = otherNotes[id];
                const row = rows.find((r) => r.otherUserId === id);
                const name = row ? rowLabel(row) : (profiles[id]?.username ?? "DM");
                const u = profiles[id];
                const online = row ? presenceByConv[row.conversation.id]?.[id] === "online" : false;
                return (
                  <button key={id} type="button" className="note-item" style={{ background: "none", border: 0, padding: 0, cursor: row ? "pointer" : "default" }}
                    onClick={() => { if (row) { setNavDir("forward"); setSelectedId(row.conversation.id); setMobilePane("detail"); } }}>
                    <div className={`note-bubble-pill ${note ? "has-note" : ""}`}>{note ? note.text : "..."}</div>
                    <div className={`note-avatar ${online ? "online-ring" : ""}`}>
                      {u?.avatarUrl ? <img src={u.avatarUrl} alt="" /> : <span>{initials(name)}</span>}
                    </div>
                    <span className="note-name" title={name}>{name}</span>
                  </button>
                );
              })}
            </div>

            <div className="note-compose-inline">
              <form style={{ display: "flex", gap: 8, width: "100%" }} onSubmit={handleSaveNote}>
                <label className="sr-only" htmlFor="note-input">Note text</label>
                <input
                  id="note-input"
                  className="field-input"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder={myNote ? "Replace your note..." : "Write a short note"}
                  maxLength={280}
                />
                <button type="submit" className="primary-button" disabled={noteBusy}>{noteBusy ? "..." : "Post"}</button>
                {myNote && <button type="button" className="secondary-button" onClick={() => void handleDeleteNote()} disabled={noteBusy}>Clear</button>}
              </form>
            </div>
            {noteError && <p className="field-error" role="alert" style={{ padding: "0 24px 8px" }}>{noteError}</p>}

            {showNewDm && (
              <div className="new-dm-panel">
                <p className="home-muted" style={{ marginBottom: 8 }}>{dmSearching ? "Searching..." : "Select a person to start a DM."}</p>
                {dmQuery.trim() && !dmSearching && dmResults.length === 0 && !dmError && (
                  <p className="home-muted" role="status">No users match “{dmQuery.trim()}”.</p>
                )}
                {dmResults.length > 0 && (
                  <ul className="user-picker-list" aria-label="Matching users">
                    {dmResults.map((u) => (
                      <li key={u.id}>
                        <button type="button" className="user-picker-row" onClick={() => void startDmWith(u)} disabled={dmBusy}>
                          <Avatar user={u} label={u.username} />
                          <span className="user-picker-name">{u.username}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {dmError && <p className="field-error" role="alert">{dmError}</p>}
              </div>
            )}

            <div className="thread-list" aria-label="Messages" ref={threadListRef}>
              {loading && <p className="inbox-empty">Loading conversations...</p>}
              {loadError && <p className="field-error" role="alert" style={{ padding: "12px 24px" }}>{loadError}</p>}
              {!loading && !loadError && rows.length === 0 && (
                <p className="inbox-empty">No conversations yet. Search for a username above to start a DM.</p>
              )}
              {rows.map((row) => {
                const selectedRow = row.conversation.id === selectedId;
                const unread = isUnread(row);
                const when = formatTime(row.conversation.lastMessageAt);
                const label = rowLabel(row);
                const otherUser = row.otherUserId ? profiles[row.otherUserId] : undefined;
                const otherOnline = row.otherUserId ? presenceByConv[row.conversation.id]?.[row.otherUserId] === "online" : false;
                return (
                  <button
                    key={row.conversation.id}
                    type="button"
                    data-conv-id={row.conversation.id}
                    className={`thread-row ${selectedRow ? "selected" : ""}`}
                    onClick={() => {
                      setNavDir("forward");
                      setSelectedId(row.conversation.id);
                      setMobilePane("detail");
                      setShowSettings(false);
                    }}
                    aria-current={selectedRow ? "true" : undefined}
                  >
                    <div className="thread-avatar-wrap">
                      <Avatar user={otherUser} label={label} />
                      {row.conversation.kind === "dm" && otherOnline && <span className="presence-dot" aria-label="Online" />}
                    </div>
                    <div className="thread-row-main">
                      <div className="thread-row-top">
                        <span className={`thread-name ${unread ? "unread" : ""}`}>{label}</span>
                        <span className="thread-meta">
                          {when && <span className="thread-time">{when}</span>}
                          {unread && <span className="thread-unread-count" aria-label="Unread">•</span>}
                        </span>
                      </div>
                      <p className={`thread-preview ${unread ? "unread" : ""}`}>
                        {row.conversation.kind === "group"
                          ? "Group"
                          : otherUser?.username
                            ? `@${otherUser.username}`
                            : "Direct message"}
                        {row.otherMember?.nicknameOverride ? ` · nickname set` : ""}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="detail-pane" aria-label="Conversation">
            <div className={`route-surface ${navDir === "back" ? "slide-back" : "slide-forward"}`} key={selected ? selected.conversation.id : "empty"}>
              {selected ? (
                <ThreadScreen
                  me={me}
                  conversation={selected.conversation}
                  members={selected.members}
                  otherUser={selected.otherUserId ? profiles[selected.otherUserId] : undefined}
                  label={rowLabel(selected)}
                  onBack={() => { setNavDir("back"); setMobilePane("list"); }}
                  onConversationRead={handleConversationRead}
                  ws={ws}
                  peerUserId={selected.otherUserId}
                  peerPresent={(() => {
                    if (!selected.otherUserId) return false;
                    const st = presenceByConv[selected.conversation.id]?.[selected.otherUserId];
                    return st !== "offline";
                  })()}
                  groupPeerUserIds={selected.members.map((m) => m.userId).filter((id) => id !== me.id)}
                  onlinePeerUserIds={(() => {
                    const known = presenceByConv[selected.conversation.id] ?? {};
                    const ids = selected.members.map((m) => m.userId).filter((id) => id !== me.id);
                    return ids.filter((id) => known[id] !== "offline");
                  })()}
                />
              ) : (
                <div className="detail-empty">
                  <div className="detail-empty-icon">
                    <span className="material-symbols-outlined" style={{ fontSize: 32 }}>chat_bubble</span>
                  </div>
                  <h2>Your messages</h2>
                  <p>Select a conversation or start a new DM to begin chatting.</p>
                  <button type="button" className="primary-button" style={{ marginTop: 8 }} onClick={() => { setShowNewDm(true); (document.querySelector('.search-input') as HTMLInputElement | null)?.focus(); }}>
                    New message
                  </button>
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
