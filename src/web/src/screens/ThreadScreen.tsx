import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import type { ConversationDTO, MediaKind, MemberDTO, MessageDTO, ReactionDTO, UserDTO } from "../../../shared/api";
import {
  ApiClientError,
  MEDIA_MAX_BYTES,
  clearMessageReaction,
  completeMediaUpload,
  createMediaIntent,
  fetchMediaBlob,
  getRtcConfig,
  listConversationReactions,
  listMessages,
  markConversationRead,
  sendMessage,
  setMessageReaction,
  uploadMediaToUrl,
} from "../api/client";
import type { WsClient } from "../api/ws";
import type { WsEvent } from "../../../shared/ws-events";
import { EPHEMERAL_WS_EVENT_TYPES } from "../../../shared/ws-events";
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
  ws: WsClient;
  peerUserId: string | null;
  peerPresent: boolean;
  /** Group live: other member IDs in this conversation (excluding me). */
  groupPeerUserIds?: string[];
  /** Group live: which of groupPeerUserIds are currently online/present. */
  onlinePeerUserIds?: string[];
};

type LivePhase = "idle" | "outgoing" | "incoming" | "connecting" | "live";

type IncomingInvite = {
  sessionId: string;
  fromUserId: string;
};

type PeerDraft = {
  senderId: string;
  text: string;
  seq: number;
  updatedAt: number;
};

type LiveReactionBurst = {
  id: string;
  senderId: string;
  reaction: string;
  createdAt: number;
};

const DRAFT_THROTTLE_MS = 120;
const DRAFT_TTL_MS = 4000;
const LIVE_REACTION_MS = 2200;
const EPHEMERAL_DC_LABEL = "facetext-ephemeral";
const QUICK_LIVE_REACTIONS = ["❤", "😂", "🔥", "👍"] as const;
const QUICK_REACTIONS = ["❤", "😂", "😮", "😢", "🔥", "👍"] as const;

type PendingMediaUpload = {
  kind: MediaKind;
  fileName: string;
  status: "uploading" | "sending";
};

const MEDIA_ACCEPT: Record<MediaKind, string> = {
  photo: "image/jpeg,image/png,image/webp,image/gif",
  video: "video/mp4,video/webm,video/quicktime",
  voice: "audio/mpeg,audio/mp4,audio/aac,audio/ogg,audio/wav,audio/webm",
};

function inferMediaKind(file: File): MediaKind | null {
  const t = file.type.toLowerCase();
  if (t.startsWith("image/")) return "photo";
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("audio/")) return "voice";
  const name = file.name.toLowerCase();
  if (/\.(jpg|jpeg|png|webp|gif|heic|heif)$/.test(name)) return "photo";
  if (/\.(mp4|webm|mov|m4v)$/.test(name)) return "video";
  if (/\.(mp3|m4a|aac|ogg|wav|weba)$/.test(name)) return "voice";
  return null;
}

function mediaKindLabel(kind: MediaKind): string {
  if (kind === "photo") return "Photo";
  if (kind === "video") return "Video";
  return "Voice note";
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isEphemeralType(type: unknown): type is (typeof EPHEMERAL_WS_EVENT_TYPES)[number] {
  return typeof type === "string" && (EPHEMERAL_WS_EVENT_TYPES as readonly string[]).includes(type);
}

function MediaView({ mediaId, label }: { mediaId: string; label: string }) {
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "error"; message: string }
    | { status: "ready"; url: string; kind: "photo" | "video" | "voice"; filename: string; contentType: string }
  >({ status: "loading" });
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    void (async () => {
      try {
        const res = await fetchMediaBlob(mediaId);
        if (cancelled) return;
        const url = URL.createObjectURL(res.blob);
        urlRef.current = url;
        const ct = (res.contentType || res.blob.type || "").toLowerCase();
        const kind: "photo" | "video" | "voice" = ct.startsWith("image/")
          ? "photo"
          : ct.startsWith("video/")
            ? "video"
            : ct.startsWith("audio/")
              ? "voice"
              : "photo";
        setState({ status: "ready", url, kind, filename: res.filename, contentType: ct });
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof ApiClientError ? err.message : "Could not load media.";
        setState({ status: "error", message: msg });
      }
    })();
    return () => {
      cancelled = true;
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
    };
  }, [mediaId]);

  function onDownload() {
    if (state.status !== "ready") return;
    const a = document.createElement("a");
    a.href = state.url;
    a.download = state.filename || `media-${mediaId}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  if (state.status === "loading") {
    return <div className="media-attachment media-loading" aria-label={`Loading ${label}`}>Loading media…</div>;
  }
  if (state.status === "error") {
    return (
      <div className="media-attachment media-error" role="alert">
        <p className="media-error-text">{state.message}</p>
      </div>
    );
  }

  return (
    <div className={`media-attachment media-kind-${state.kind}`}>
      {state.kind === "photo" && (
        <img className="media-image" src={state.url} alt={label} loading="lazy" />
      )}
      {state.kind === "video" && (
        <video className="media-video" src={state.url} controls playsInline preload="metadata" />
      )}
      {state.kind === "voice" && (
        <audio className="media-audio" src={state.url} controls preload="metadata" />
      )}
      <div className="media-actions">
        <button type="button" className="message-reply-action media-download-button" onClick={onDownload} aria-label={`Download ${label}`}>
          Download
        </button>
      </div>
    </div>
  );
}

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

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

export function ThreadScreen({
  me,
  conversation,
  members,
  otherUser,
  label,
  onBack,
  onConversationRead,
  ws,
  peerUserId,
  peerPresent,
  groupPeerUserIds,
  onlinePeerUserIds,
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
  const [mediaUpload, setMediaUpload] = useState<PendingMediaUpload | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [reactionsByMessageId, setReactionsByMessageId] = useState<Record<string, ReactionDTO[]>>({});
  const [reactionMenuMessageId, setReactionMenuMessageId] = useState<string | null>(null);
  const [reactionBusy, setReactionBusy] = useState<Record<string, boolean>>({});
  const [wsStatus, setWsStatus] = useState<string>("idle");
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const voiceInputRef = useRef<HTMLInputElement | null>(null);
  const shouldStickToBottomRef = useRef(true);

  // --- Live (video-only) state; supports 1:1 and group mesh (<=6 participants total) ---
  const [livePhase, setLivePhase] = useState<LivePhase>("idle");
  const [incomingInvite, setIncomingInvite] = useState<IncomingInvite | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [remoteTiles, setRemoteTiles] = useState<Array<{ peerId: string; stream: MediaStream }>>([]);
  const hasRemoteVideo = remoteTiles.length > 0;
  function setHasRemoteVideoCompat(_v: boolean) { /* remoteTiles is the source of truth */ }
  const livePhaseRef = useRef<LivePhase>("idle");
  const sessionIdRef = useRef<string | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const peerStatesRef = useRef<Map<string, {
    pc: RTCPeerConnection | null;
    dc: RTCDataChannel | null;
    pendingIce: RTCIceCandidateInit[];
    iceRestarting: boolean;
    offerer: boolean;
  }>>(new Map());
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const offererRefWasInviterRef = useRef(false);

  // --- Ephemeral drafts + live reactions (Ticket 15, never persisted/logged) ---
  const [peerDrafts, setPeerDrafts] = useState<Record<string, PeerDraft>>({});
  const [liveReactions, setLiveReactions] = useState<LiveReactionBurst[]>([]);
  const localDraftSeqRef = useRef(0);
  const draftThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDraftSentRef = useRef<string | null>(null);
  const peerDraftSeqRef = useRef<Record<string, number>>({});
  const peerDraftTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const seenReactionNoncesRef = useRef<Map<string, number>>(new Map());

  function setPhase(next: LivePhase) {
    livePhaseRef.current = next;
    setLivePhase(next);
  }

  function getOrCreatePeerState(peerId: string) {
    let st = peerStatesRef.current.get(peerId);
    if (!st) {
      st = { pc: null, dc: null, pendingIce: [], iceRestarting: false, offerer: false };
      peerStatesRef.current.set(peerId, st);
    }
    return st;
  }

  function setRemoteStream(peerId: string, stream: MediaStream) {
    remoteStreamsRef.current.set(peerId, stream);
    setRemoteTiles(Array.from(remoteStreamsRef.current.entries()).map(([id, s]) => ({ peerId: id, stream: s })));
  }

  function removeRemoteStream(peerId: string) {
    remoteStreamsRef.current.delete(peerId);
    setRemoteTiles(Array.from(remoteStreamsRef.current.entries()).map(([id, s]) => ({ peerId: id, stream: s })));
  }

  function closePeer(peerId: string) {
    const st = peerStatesRef.current.get(peerId);
    if (!st) return;
    if (st.dc) {
      st.dc.onmessage = null; st.dc.onclose = null; st.dc.onerror = null;
      try { st.dc.close(); } catch { /* ignore */ }
      st.dc = null;
    }
    if (st.pc) {
      st.pc.onicecandidate = null; st.pc.ontrack = null; st.pc.oniceconnectionstatechange = null;
      st.pc.onconnectionstatechange = null; st.pc.ondatachannel = null;
      try { st.pc.close(); } catch { /* ignore */ }
      st.pc = null;
    }
    st.pendingIce = [];
    st.iceRestarting = false;
    peerStatesRef.current.delete(peerId);
    removeRemoteStream(peerId);
  }

  function closeAllPeers() {
    for (const peerId of Array.from(peerStatesRef.current.keys())) closePeer(peerId);
    peerStatesRef.current.clear();
    remoteStreamsRef.current.clear();
    setRemoteTiles([]);
  }

  // Deterministic mesh offerer rule to avoid glare: lower userId offers to higher userId.
  function shouldOfferTo(peerId: string): boolean {
    return me.id < peerId;
  }

  const isGroup = conversation.kind === "group";
  const callPeerIds = (isGroup ? (groupPeerUserIds ?? members.map((m) => m.userId).filter((id) => id !== me.id)) : (peerUserId ? [peerUserId] : []))
    .filter((id) => id && id !== me.id);
  const callPeerIdsKey = callPeerIds.slice().sort().join(",");
  const onlinePeerIds = isGroup ? (onlinePeerUserIds ?? []) : (peerUserId && peerPresent ? [peerUserId] : []);
  const anyPeerPresent = onlinePeerIds.some((id) => id !== me.id);

  function sendToAllPeers(event: WsEvent) {
    // WS relay is the reliable multi-peer path (server relays by toUserId for signals; ephemeral/lifecycle are session-scoped).
    ws.send(event);
  }

  function clearDraftThrottle() {
    if (draftThrottleRef.current) {
      clearTimeout(draftThrottleRef.current);
      draftThrottleRef.current = null;
    }
  }

  function clearPeerDraftTimer(senderId: string) {
    const t = peerDraftTimersRef.current[senderId];
    if (t) clearTimeout(t);
    delete peerDraftTimersRef.current[senderId];
  }

  function clearAllPeerDrafts() {
    for (const t of Object.values(peerDraftTimersRef.current)) clearTimeout(t);
    peerDraftTimersRef.current = {};
    peerDraftSeqRef.current = {};
    setPeerDrafts({});
  }

  function removePeerDraft(senderId: string) {
    clearPeerDraftTimer(senderId);
    setPeerDrafts((prev) => {
      if (!(senderId in prev)) return prev;
      const next = { ...prev };
      delete next[senderId];
      return next;
    });
  }

  function upsertPeerDraft(senderId: string, seq: number, text: string) {
    const lastSeq = peerDraftSeqRef.current[senderId] ?? -1;
    if (seq <= lastSeq) return; // stale/out-of-order
    peerDraftSeqRef.current[senderId] = seq;
    setPeerDrafts((prev) => ({ ...prev, [senderId]: { senderId, seq, text, updatedAt: Date.now() } }));
    clearPeerDraftTimer(senderId);
    peerDraftTimersRef.current[senderId] = setTimeout(() => {
      // expire locally after TTL without update
      setPeerDrafts((prev) => {
        const cur = prev[senderId];
        if (!cur || cur.seq !== seq) return prev;
        const next = { ...prev };
        delete next[senderId];
        return next;
      });
      delete peerDraftTimersRef.current[senderId];
    }, DRAFT_TTL_MS);
  }

  function emitLiveReactionBurst(senderId: string, reaction: string) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const burst: LiveReactionBurst = { id, senderId, reaction, createdAt: Date.now() };
    setLiveReactions((prev) => [...prev.slice(-12), burst]);
    setTimeout(() => {
      setLiveReactions((prev) => prev.filter((r) => r.id !== id));
    }, LIVE_REACTION_MS);
  }

  function canSendEphemeral(): boolean {
    const phase = livePhaseRef.current;
    return Boolean(sessionIdRef.current) && phase !== "idle" && phase !== "incoming";
  }

  function sendEphemeral(event: Record<string, unknown>): boolean {
    const sid = sessionIdRef.current;
    if (!sid || !canSendEphemeral()) return false;
    // Primary: DataChannel when open (best-effort to each peer). Also send via WS fallback
    // so peers without an open DC (or in group mesh) still receive it.
    let sentDc = false;
    for (const st of peerStatesRef.current.values()) {
      const dc = st.dc;
      if (dc && dc.readyState === "open") {
        try { dc.send(JSON.stringify(event)); sentDc = true; } catch { /* ignore */ }
      }
    }
    // WS relay fallback/broadcast for active session (server relays to session participants).
    try {
      ws.send(event as unknown as WsEvent);
      return true;
    } catch {
      return sentDc;
    }
  }

  function sendDraftClear(reason: "sent" | "deleted" | "disconnected" | "session-ended") {
    clearDraftThrottle();
    const sid = sessionIdRef.current;
    if (!sid) return;
    if (lastDraftSentRef.current === null && reason !== "session-ended" && reason !== "disconnected") {
      // nothing was sent as a draft; skip noise
      return;
    }
    lastDraftSentRef.current = null;
    // Allow best-effort clear during teardown/disconnect even if phase is flipping.
    const phase = livePhaseRef.current;
    const canSend = phase !== "idle" && phase !== "incoming";
    if (!canSend && reason !== "session-ended" && reason !== "disconnected") return;
    const event = {
      type: "draft:clear",
      conversationId: conversation.id,
      sessionId: sid,
      senderId: me.id,
      reason,
    };
    for (const st of peerStatesRef.current.values()) {
      const dc = st.dc;
      if (dc && dc.readyState === "open") {
        try { dc.send(JSON.stringify(event)); } catch { /* fall through */ }
      }
    }
    try { ws.send(event as unknown as WsEvent); } catch { /* best effort */ }
  }

  function scheduleDraftUpdate(text: string) {
    if (!canSendEphemeral()) return;
    clearDraftThrottle();
    draftThrottleRef.current = setTimeout(() => {
      draftThrottleRef.current = null;
      if (!canSendEphemeral()) return;
      const sid = sessionIdRef.current;
      if (!sid) return;
      const current = text;
      // If emptied before flush, clear instead.
      if (!current.trim()) {
        sendDraftClear("deleted");
        return;
      }
      const nextSeq = localDraftSeqRef.current + 1;
      localDraftSeqRef.current = nextSeq;
      lastDraftSentRef.current = current;
      sendEphemeral({
        type: "draft:update",
        conversationId: conversation.id,
        sessionId: sid,
        senderId: me.id,
        seq: nextSeq,
        text: current,
      });
    }, DRAFT_THROTTLE_MS);
  }

  function handleLocalDraftChange(next: string) {
    setDraft(next);
    if (!canSendEphemeral()) return;
    if (!next.trim()) {
      // Empty composer: clear any pending/previous draft.
      sendDraftClear("deleted");
      return;
    }
    scheduleDraftUpdate(next);
  }

  function handleIncomingEphemeral(event: unknown) {
    if (!isRecord(event) || !isEphemeralType(event.type)) return;
    const type = event.type;
    if (event.conversationId !== conversation.id) return;
    const sid = sessionIdRef.current;
    if (!sid || event.sessionId !== sid) return;
    const senderId = typeof event.senderId === "string" ? event.senderId : null;
    if (!senderId || senderId === me.id) return;

    if (type === "draft:update") {
      if (typeof event.seq !== "number" || typeof event.text !== "string") return;
      upsertPeerDraft(senderId, event.seq, event.text);
      return;
    }
    if (type === "draft:clear") {
      removePeerDraft(senderId);
      return;
    }
    if (type === "reaction:live") {
      if (typeof event.reaction !== "string") return;
      const nonce = typeof (event as { nonce?: unknown }).nonce === "string" ? (event as { nonce: string }).nonce : "";
      if (nonce) {
        const key = `${String(event.sessionId)}|${senderId}|${nonce}`;
        const now = Date.now();
        const seen = seenReactionNoncesRef.current;
        if (seen.size > 200) {
          for (const [k, ts] of seen) {
            if (now - ts > 10_000) seen.delete(k);
          }
        }
        const prev = seen.get(key);
        if (prev && now - prev < 10_000) return; // duplicate (DC+WS)
        seen.set(key, now);
      }
      emitLiveReactionBurst(senderId, event.reaction);
    }
  }

  function attachDataChannel(peerId: string, channel: RTCDataChannel) {
    const st = getOrCreatePeerState(peerId);
    if (st.dc && st.dc !== channel) {
      try { st.dc.close(); } catch { /* ignore */ }
    }
    st.dc = channel;
    channel.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      try {
        const parsed: unknown = JSON.parse(ev.data);
        handleIncomingEphemeral(parsed);
      } catch {
        // ignore malformed ephemeral payload
      }
    };
    channel.onclose = () => {
      const cur = peerStatesRef.current.get(peerId);
      if (cur && cur.dc === channel) cur.dc = null;
    };
    channel.onerror = () => {
      const cur = peerStatesRef.current.get(peerId);
      if (cur && cur.dc === channel) cur.dc = null;
    };
  }

  function reactionsFor(messageId: string): ReactionDTO[] {
    return reactionsByMessageId[messageId] ?? [];
  }

  function groupedReactions(messageId: string): { emoji: string; count: number; mine: boolean }[] {
    const rows = reactionsFor(messageId);
    const byEmoji = new Map<string, { emoji: string; count: number; mine: boolean }>();
    for (const r of rows) {
      const g = byEmoji.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false };
      g.count += 1;
      if (r.userId === me.id) g.mine = true;
      byEmoji.set(r.emoji, g);
    }
    return Array.from(byEmoji.values());
  }

  function myReaction(messageId: string): ReactionDTO | undefined {
    return reactionsFor(messageId).find((r) => r.userId === me.id);
  }

  async function togglePersistentReaction(messageId: string, emoji: string) {
    if (reactionBusy[messageId]) return;
    const prevList = reactionsFor(messageId);
    const current = prevList.find((r) => r.userId === me.id);
    const removing = current?.emoji === emoji;
    setReactionBusy((p) => ({ ...p, [messageId]: true }));
    // optimistic
    setReactionsByMessageId((prev) => {
      const list = (prev[messageId] ?? []).filter((r) => r.userId !== me.id);
      if (!removing) {
        list.push({ messageId, userId: me.id, emoji, createdAt: new Date().toISOString() });
      }
      return { ...prev, [messageId]: list };
    });
    try {
      if (removing) {
        await clearMessageReaction(messageId);
      } else {
        const res = await setMessageReaction(messageId, emoji);
        setReactionsByMessageId((prev) => {
          const list = (prev[messageId] ?? []).filter((r) => r.userId !== me.id);
          list.push(res.reaction);
          return { ...prev, [messageId]: list };
        });
      }
    } catch (err) {
      // revert to previous snapshot
      setReactionsByMessageId((prev) => ({ ...prev, [messageId]: prevList }));
      setSendError(errorMessage(err));
    } finally {
      setReactionBusy((p) => { const n = { ...p }; delete n[messageId]; return n; });
    }
  }

  function openReactionMenu(messageId: string) {
    setReactionMenuMessageId((prev) => (prev === messageId ? null : messageId));
  }

  function closeReactionMenu() {
    setReactionMenuMessageId(null);
  }

  function onMessagePointerDown(messageId: string) {
    longPressFiredRef.current = false;
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      longPressFiredRef.current = true;
      setReactionMenuMessageId(messageId);
    }, 450);
  }

  function clearLongPress() {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }

  async function copyMessageText(msg: MessageDTO) {
    const text = msg.body?.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // clipboard may be unavailable; ignore silently
    }
  }

  function downloadMessageMedia(msg: MessageDTO) {
    if (!msg.mediaId) return;
    // Reuse MediaView's download behavior by opening the download endpoint in a new tab.
    // The endpoint requires auth header for fetch; simplest safe fallback is to trigger a blob download.
    void (async () => {
      try {
        const res = await fetchMediaBlob(msg.mediaId!);
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename || `media-${msg.mediaId}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        setMediaError(errorMessage(err));
      }
    })();
  }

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

  const peerDraftList = useMemo(
    () => Object.values(peerDrafts).sort((a, b) => a.senderId.localeCompare(b.senderId)),
    [peerDrafts],
  );

  const replyTarget = replyToId ? messageById.get(replyToId) ?? null : null;

  useEffect(() => {
    setTheme(loadThreadTheme(conversation.id));
    setDraft("");
    setSendError(null);
    setReplyToId(null);
    setMessages([]);
    setNextCursor(null);
    setLoadError(null);
    setMediaUpload(null);
    setMediaError(null);
    setReactionsByMessageId({});
    setReactionMenuMessageId(null);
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

      // Persistent reactions (Ticket 22). Best-effort; missing endpoint must not break thread.
      try {
        const res = await listConversationReactions(conversation.id);
        if (!cancelled) {
          const grouped: Record<string, ReactionDTO[]> = {};
          for (const r of res.items) {
            (grouped[r.messageId] ??= []).push(r);
          }
          setReactionsByMessageId(grouped);
        }
      } catch {
        // Reactions are additive; ignore load failures (e.g. endpoint not mounted yet).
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
  }, [messages, loading, peerDraftList.length]);

  // Keep local preview attached when the video element mounts/changes.
  useEffect(() => {
    const el = localVideoRef.current;
    if (el && localStreamRef.current && el.srcObject !== localStreamRef.current) {
      el.srcObject = localStreamRef.current;
      void el.play().catch(() => {});
    }
  });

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

  async function handleMediaPick(kind: MediaKind, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file
    if (!file) return;
    if (mediaUpload || sending) return;

    const inferred = inferMediaKind(file);
    const actualKind = inferred ?? kind;
    if (kind === "photo" && actualKind !== "photo") {
      setMediaError("Please choose an image file.");
      return;
    }
    if (kind === "video" && actualKind !== "video") {
      setMediaError("Please choose a video file.");
      return;
    }
    if (kind === "voice" && actualKind !== "voice") {
      setMediaError("Please choose an audio file.");
      return;
    }

    const max = MEDIA_MAX_BYTES[kind];
    if (file.size <= 0) {
      setMediaError("File is empty.");
      return;
    }
    if (file.size > max) {
      setMediaError(`${mediaKindLabel(kind)} is too large (${formatBytes(file.size)}). Max ${formatBytes(max)}.`);
      return;
    }

    const mimeType = file.type || (kind === "photo" ? "image/jpeg" : kind === "video" ? "video/mp4" : "audio/mpeg");
    setMediaError(null);
    setSendError(null);
    setMediaUpload({ kind, fileName: file.name || kind, status: "uploading" });
    try {
      const intent = await createMediaIntent({
        kind,
        mimeType,
        sizeBytes: file.size,
        conversationId: conversation.id,
      });
      await uploadMediaToUrl(intent.upload, file);
      setMediaUpload({ kind, fileName: file.name || kind, status: "sending" });
      await completeMediaUpload(intent.media.id);
      const msg = await sendMessage({
        conversationId: conversation.id,
        clientMessageId: crypto.randomUUID(),
        body: null,
        mediaId: intent.media.id,
        replyToMessageId: replyToId,
      });
      setMessages((prev) => mergeMessages(prev, [msg]));
      setReplyToId(null);
      shouldStickToBottomRef.current = true;
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    } catch (err) {
      setMediaError(errorMessage(err));
    } finally {
      setMediaUpload(null);
    }
  }

  async function handleSend() {
    const body = draft.trim();
    if (!body || sending) return;
    // Ephemeral: sending clears the ghost draft for peers (durable message takes over).
    if (livePhaseRef.current !== "idle" && sessionIdRef.current) {
      sendDraftClear("sent");
    }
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
  function stopLiveMedia() {
    const s = localStreamRef.current;
    if (s) {
      for (const t of s.getTracks()) t.stop();
    }
    localStreamRef.current = null;
    const localEl = localVideoRef.current;
    if (localEl) localEl.srcObject = null;
  }

  function closePc() {
    closeAllPeers();
  }

  function resetEphemeralState() {
    clearDraftThrottle();
    lastDraftSentRef.current = null;
    localDraftSeqRef.current = 0;
    clearAllPeerDrafts();
    setLiveReactions([]);
  }

  function cleanupLive(resetPhase: boolean) {
    closeAllPeers();
    stopLiveMedia();
    sessionIdRef.current = null;
    offererRefWasInviterRef.current = false;
    setIncomingInvite(null);
    resetEphemeralState();
    if (resetPhase) setPhase("idle");
  }

  function endLiveSession(reason: "ended-by-user" | "declined" | "cancelled" | "error") {
    const sid = sessionIdRef.current;
    // Ephemeral: clear own ghost draft before teardown (never persisted/logged).
    sendDraftClear("session-ended");
    // Send live:end when we have an active/known session (best-effort).
    if (sid) {
      try {
        ws.send({
          type: "live:end",
          conversationId: conversation.id,
          sessionId: sid,
          fromUserId: me.id,
          reason,
        });
      } catch {
        // WS may be disconnected; local cleanup still runs.
      }
    }
    cleanupLive(true);
  }

  async function startLocalVideo(): Promise<MediaStream> {
    if (localStreamRef.current) return localStreamRef.current;
    // VIDEO-ONLY INVARIANT (Ticket 14): never request microphone permission and never add audio tracks.
    // Camera-only live mode: constraints set audio=false; never enable audio capture or attach audio tracks.
    const constraints: MediaStreamConstraints = { video: true, audio: false };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    // Defensive: remove any unexpected audio track (should be none given constraints); never add audio.
    for (const t of stream.getAudioTracks()) {
      t.stop();
      stream.removeTrack(t);
    }
    localStreamRef.current = stream;
    const localEl = localVideoRef.current;
    if (localEl) {
      localEl.srcObject = stream;
      void localEl.play().catch(() => {});
    }
    return stream;
  }

  async function makePc(peerId: string, sessionId: string, isOfferer: boolean): Promise<RTCPeerConnection> {
    let iceServers: RTCIceServer[] = [];
    try {
      const cfg = await getRtcConfig();
      iceServers = (cfg.iceServers ?? []).map((s) => ({
        urls: s.urls as string | string[],
        ...(s.username ? { username: s.username } : {}),
        ...(s.credential ? { credential: s.credential } : {}),
      }));
    } catch {
      // Endpoint may be unavailable in local dev without TURN; continue with browser defaults.
    }

    const pc = new RTCPeerConnection({ iceServers });
    const st = getOrCreatePeerState(peerId);
    // Close any previous pc for this peer.
    if (st.pc && st.pc !== pc) {
      try { st.pc.close(); } catch { /* ignore */ }
    }
    st.pc = pc;
    st.offerer = isOfferer;
    st.pendingIce = [];
    st.iceRestarting = false;

    // Ephemeral transport: DataChannel primary, WS relay fallback (Ticket 15).
    pc.ondatachannel = (ev) => {
      if (ev.channel.label === EPHEMERAL_DC_LABEL) {
        attachDataChannel(peerId, ev.channel);
      }
    };
    if (isOfferer) {
      const dc = pc.createDataChannel(EPHEMERAL_DC_LABEL, { ordered: true });
      attachDataChannel(peerId, dc);
    }

    pc.onicecandidate = (ev) => {
      if (!ev.candidate || !sessionIdRef.current) return;
      try {
        ws.send({
          type: "signal:ice",
          conversationId: conversation.id,
          sessionId: sessionIdRef.current,
          fromUserId: me.id,
          toUserId: peerId,
          candidate: {
            candidate: ev.candidate.candidate,
            sdpMid: ev.candidate.sdpMid,
            sdpMLineIndex: ev.candidate.sdpMLineIndex,
            usernameFragment: ev.candidate.usernameFragment ?? null,
          },
        });
      } catch {
        /* ignore; candidate loss is survivable */
      }
    };

    pc.ontrack = (ev) => {
      const [stream] = ev.streams;
      const resolved = stream ?? new MediaStream([ev.track]);
      setRemoteStream(peerId, resolved);
      setHasRemoteVideoCompat(true);
      if (livePhaseRef.current === "connecting" || livePhaseRef.current === "outgoing") {
        setPhase("live");
      }
    };

    pc.oniceconnectionstatechange = () => {
      const iceState = pc.iceConnectionState;
      if (iceState === "connected" || iceState === "completed") {
        st.iceRestarting = false;
        if (livePhaseRef.current === "connecting") setPhase("live");
      } else if (iceState === "disconnected" || iceState === "failed") {
        // Best-effort ICE restart within reconnect grace window (offerer only).
        if (st.offerer && sessionIdRef.current && !st.iceRestarting) {
          st.iceRestarting = true;
          void (async () => {
            try {
              const offer = await pc.createOffer({ iceRestart: true });
              await pc.setLocalDescription(offer);
              ws.send({
                type: "signal:offer",
                conversationId: conversation.id,
                sessionId: sessionIdRef.current as string,
                fromUserId: me.id,
                toUserId: peerId,
                sdp: { type: "offer", sdp: offer.sdp ?? "" },
              });
            } catch {
              // Reconnect is best-effort; user can end call manually.
            }
          })();
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        removeRemoteStream(peerId);
        // Keep session alive while other peers may still be connected.
      }
    };

    return pc;
  }

  async function flushPendingIce(pc: RTCPeerConnection, peerId: string) {
    const st = peerStatesRef.current.get(peerId);
    if (!st) return;
    const queued = st.pendingIce.splice(0, st.pendingIce.length);
    for (const c of queued) {
      try {
        await pc.addIceCandidate(c);
      } catch {
        /* ignore bad/stale candidate */
      }
    }
  }

  async function ensurePeerOffer(peerId: string) {
    const sid = sessionIdRef.current;
    if (!sid || !peerId || peerId === me.id) return;
    const existing = peerStatesRef.current.get(peerId);
    if (existing?.pc && (existing.pc.signalingState !== "closed")) return;
    const stream = await startLocalVideo();
    const pc = await makePc(peerId, sid, true);
    for (const track of stream.getVideoTracks()) {
      if (!pc.getSenders().some((s) => s.track === track)) pc.addTrack(track, stream);
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    ws.send({
      type: "signal:offer",
      conversationId: conversation.id,
      sessionId: sid,
      fromUserId: me.id,
      toUserId: peerId,
      sdp: { type: "offer", sdp: offer.sdp ?? "" },
    });
  }

  async function startOutgoingCall() {
    if (callPeerIds.length === 0) return;
    if (!anyPeerPresent) return;
    if (livePhaseRef.current !== "idle") return;
    setLiveError(null);
    const sessionId = crypto.randomUUID();
    sessionIdRef.current = sessionId;
    offererRefWasInviterRef.current = true;
    resetEphemeralState();
    setPhase("outgoing");
    try {
      ws.send({
        type: "live:invite",
        conversationId: conversation.id,
        sessionId,
        fromUserId: me.id,
        toUserIds: callPeerIds,
      });
    } catch (err) {
      setLiveError(errorMessage(err));
      cleanupLive(true);
    }
  }

  async function acceptIncomingCall() {
    const inv = incomingInvite;
    if (!inv) return;
    if (livePhaseRef.current !== "incoming") return;
    setLiveError(null);
    offererRefWasInviterRef.current = false;
    resetEphemeralState();
    setPhase("connecting");
    try {
      const stream = await startLocalVideo();
      // Create a placeholder peer state for the inviter; the inviter's offer will arrive and be answered.
      getOrCreatePeerState(inv.fromUserId);
      // Also prime local tracks so when offers arrive we can answer with video.
      // (PCs are created per incoming offer; we just ensure camera is ready.)
      void stream; // camera warmed
      // Accept tells server we are a participant so signaling relay is authorized.
      ws.send({
        type: "live:accept",
        conversationId: conversation.id,
        sessionId: inv.sessionId,
        fromUserId: me.id,
      });
      setIncomingInvite(null);
    } catch (err) {
      setLiveError(errorMessage(err));
      try {
        ws.send({
          type: "live:decline",
          conversationId: conversation.id,
          sessionId: inv.sessionId,
          fromUserId: me.id,
          reason: "busy",
        });
      } catch { /* ignore */ }
      cleanupLive(true);
    }
  }

  function declineIncomingCall() {
    const inv = incomingInvite;
    if (!inv) return;
    try {
      ws.send({
        type: "live:decline",
        conversationId: conversation.id,
        sessionId: inv.sessionId,
        fromUserId: me.id,
        reason: "declined",
      });
    } catch { /* ignore */ }
    setIncomingInvite(null);
    cleanupLive(true);
  }

  function hangUp() {
    endLiveSession(livePhaseRef.current === "outgoing" ? "cancelled" : "ended-by-user");
  }

  // Handle incoming WS events for live/signaling in this conversation.
  useEffect(() => {
    function onEvent(event: WsEvent) {
      // Ephemeral events (drafts/reactions): never persisted/logged.
      if (event.type === "draft:update" || event.type === "draft:clear" || event.type === "reaction:live") {
        handleIncomingEphemeral(event);
        return;
      }

      // Real-time durable message created.
      if (event.type === "message:created") {
        if (event.conversationId !== conversation.id) return;
        const m = event.message;
        const msg: MessageDTO = {
          id: m.id,
          conversationId: m.conversationId,
          senderId: m.senderId,
          clientMessageId: m.clientMessageId,
          body: m.text ?? null,
          mediaId: m.mediaId ?? null,
          replyToMessageId: m.replyToMessageId ?? null,
          createdAt: m.createdAt,
        };
        setMessages((prev) => mergeMessages(prev, [msg]));
        // Mark read best-effort for incoming messages in the active thread.
        if (m.senderId !== me.id) {
          void markConversationRead(conversation.id, { lastReadAt: msg.createdAt })
            .then((res) => onConversationRead(conversation.id, res.member.lastReadAt ?? msg.createdAt))
            .catch(() => { /* best-effort */ });
        } else {
          onConversationRead(conversation.id, msg.createdAt);
        }
        if (shouldStickToBottomRef.current) {
          requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
        }
        return;
      }

      // Durable reaction update (broadcast to conversation members).
      if (event.type === "reaction:updated") {
        if (event.conversationId !== conversation.id) return;
        setReactionsByMessageId((prev) => {
          const list = (prev[event.messageId] ?? []).filter((r) => r.userId !== event.userId);
          if (event.emoji !== null) {
            list.push({
              messageId: event.messageId,
              userId: event.userId,
              emoji: event.emoji,
              createdAt: event.createdAt,
            });
          }
          return { ...prev, [event.messageId]: list };
        });
        return;
      }

      // Live invite for this conversation.
      if (event.type === "live:invite") {
        if (event.conversationId !== conversation.id) return;
        if (event.fromUserId === me.id) return; // our own echoed invite
        if (!event.toUserIds.includes(me.id)) return;
        if (livePhaseRef.current !== "idle") {
          // Busy: decline.
          try {
            ws.send({
              type: "live:decline",
              conversationId: conversation.id,
              sessionId: event.sessionId,
              fromUserId: me.id,
              reason: "busy",
            });
          } catch { /* ignore */ }
          return;
        }
        sessionIdRef.current = event.sessionId;
        getOrCreatePeerState(event.fromUserId);
        setIncomingInvite({ sessionId: event.sessionId, fromUserId: event.fromUserId });
        setLiveError(null);
        setPhase("incoming");
        return;
      }

      if (event.type === "live:accept") {
        if (event.conversationId !== conversation.id) return;
        if (event.sessionId !== sessionIdRef.current) return;
        if (event.fromUserId === me.id) return;

        const from = event.fromUserId;

        // Inviter side: peer accepted our invite -> create PC + offer to them.
        if (livePhaseRef.current === "outgoing" || (livePhaseRef.current !== "idle" && sessionIdRef.current)) {
          // If we are the inviter (outgoing) or already in-session, connect to the accepting peer.
          // Deterministic rule: lower userId offers to avoid glare in mesh.
          const weAreInviter = livePhaseRef.current === "outgoing" || (offererRefWasInviterRef.current === true);
          const shouldOffer = weAreInviter ? true : shouldOfferTo(from);
          if (shouldOffer) {
            void (async () => {
              try {
                if (livePhaseRef.current === "outgoing") setPhase("connecting");
                await ensurePeerOffer(from);
              } catch (err) {
                setLiveError(errorMessage(err));
                // Don't end whole session for one peer failure in group.
                if (!isGroup) endLiveSession("error");
              }
            })();
          }
        }
        return;
      }

      if (event.type === "live:decline") {
        if (event.conversationId !== conversation.id) return;
        if (event.sessionId !== sessionIdRef.current) return;
        if (event.fromUserId === me.id) return;
        if (livePhaseRef.current === "outgoing" || livePhaseRef.current === "connecting") {
          // In group, one decline doesn't end the whole session; in 1:1 it does.
          if (!isGroup) {
            setLiveError(event.reason === "busy" ? "The other person is busy." : "Call declined.");
            cleanupLive(true);
          } else {
            // If nobody is connected and we're still outgoing, keep waiting; just note it.
            setLiveError(event.reason === "busy" ? "A person is busy." : "A person declined.");
          }
        }
        return;
      }

      if (event.type === "live:end") {
        if (event.conversationId !== conversation.id) return;
        if (sessionIdRef.current && event.sessionId !== sessionIdRef.current) return;
        if (event.fromUserId === me.id) return;
        if (livePhaseRef.current === "idle") {
          if (incomingInvite && event.sessionId === incomingInvite.sessionId) {
            setIncomingInvite(null);
            cleanupLive(true);
          }
          return;
        }
        if (isGroup) {
          // A peer left; remove just that peer. End session only if no peers remain.
          closePeer(event.fromUserId);
          const remaining = peerStatesRef.current.size;
          if (remaining === 0 && livePhaseRef.current !== "outgoing") {
            setLiveError(event.reason === "disconnected" ? "Call ended (disconnected)." : null);
            cleanupLive(true);
          }
        } else {
          setLiveError(event.reason === "disconnected" ? "Call ended (disconnected)." : null);
          cleanupLive(true);
        }
        return;
      }

      if (event.type === "signal:offer") {
        if (event.conversationId !== conversation.id) return;
        if (event.sessionId !== sessionIdRef.current) return;
        if (event.toUserId !== me.id) return;
        if (event.fromUserId === me.id) return;
        const from = event.fromUserId;
        void (async () => {
          try {
            let st = peerStatesRef.current.get(from);
            let pc = st?.pc ?? null;
            if (!pc) {
              const stream = localStreamRef.current ?? (await startLocalVideo());
              pc = await makePc(from, event.sessionId, false);
              for (const track of stream.getVideoTracks()) {
                if (!pc.getSenders().some((s) => s.track === track)) pc.addTrack(track, stream);
              }
            }
            await pc.setRemoteDescription({ type: "offer", sdp: event.sdp.sdp });
            await flushPendingIce(pc, from);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            ws.send({
              type: "signal:answer",
              conversationId: conversation.id,
              sessionId: event.sessionId,
              fromUserId: me.id,
              toUserId: from,
              sdp: { type: "answer", sdp: answer.sdp ?? "" },
            });
            if (livePhaseRef.current === "connecting" || livePhaseRef.current === "outgoing") {
              setPhase("live");
            }
          } catch (err) {
            setLiveError(errorMessage(err));
          }
        })();
        return;
      }

      if (event.type === "signal:answer") {
        if (event.conversationId !== conversation.id) return;
        if (event.sessionId !== sessionIdRef.current) return;
        if (event.toUserId !== me.id) return;
        if (event.fromUserId === me.id) return;
        const from = event.fromUserId;
        void (async () => {
          const st = peerStatesRef.current.get(from);
          const pc = st?.pc;
          if (!pc) return;
          try {
            await pc.setRemoteDescription({ type: "answer", sdp: event.sdp.sdp });
            await flushPendingIce(pc, from);
            if (livePhaseRef.current === "connecting") setPhase("live");
          } catch (err) {
            setLiveError(errorMessage(err));
          }
        })();
        return;
      }

      if (event.type === "signal:ice") {
        if (event.conversationId !== conversation.id) return;
        if (event.sessionId !== sessionIdRef.current) return;
        if (event.toUserId !== me.id) return;
        if (event.fromUserId === me.id) return;
        const from = event.fromUserId;
        const candidate: RTCIceCandidateInit = {
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid ?? undefined,
          sdpMLineIndex: event.candidate.sdpMLineIndex ?? undefined,
          usernameFragment: event.candidate.usernameFragment ?? undefined,
        };
        const st = peerStatesRef.current.get(from);
        const pc = st?.pc;
        if (!pc || !pc.remoteDescription) {
          const sst = getOrCreatePeerState(from);
          sst.pendingIce.push(candidate);
          return;
        }
        void pc.addIceCandidate(candidate).catch(() => { /* ignore */ });
      }
    }

    const off = ws.onEvent(onEvent);
    return () => {
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id, me.id, ws, isGroup, callPeerIdsKey]);

  // Best-effort draft clear on WS disconnect while live.
  useEffect(() => {
    const off = ws.onStatus((status) => {
      if ((status === "closed" || status === "error" || status === "reconnecting") && livePhaseRef.current !== "idle" && sessionIdRef.current) {
        sendDraftClear("disconnected");
      }
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws, conversation.id]);

  useEffect(() => {
    return ws.onStatus((s) => setWsStatus(s));
  }, [ws]);

  // Resync after WS reconnect (missed message:created events while disconnected).
  useEffect(() => {
    const off = ws.onReconnect(() => {
      void (async () => {
        try {
          const page = await listMessages(conversation.id, { limit: 50 });
          setMessages((prev) => mergeMessages(prev, normalizeMessagePage(page.items)));
          setNextCursor((prev) => prev ?? page.nextCursor);
        } catch {
          // best-effort resync
        }
        try {
          const res = await markConversationRead(conversation.id, {});
          onConversationRead(conversation.id, res.member.lastReadAt ?? new Date().toISOString());
        } catch {
          // best-effort
        }
      })();
    });
    return off;
  }, [ws, conversation.id, onConversationRead]);

  // Cleanup on unmount / conversation switch.
  useEffect(() => {
    return () => {
      if (sessionIdRef.current) {
        sendDraftClear("session-ended");
      }
      const sid = sessionIdRef.current;
      if (sid) {
        try {
          ws.send({
            type: "live:end",
            conversationId: conversation.id,
            sessionId: sid,
            fromUserId: me.id,
            reason: "ended-by-user",
          });
        } catch { /* ignore */ }
      }
      cleanupLive(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id]);


  const headerNote =
    conversation.kind === "group"
      ? "Group conversation"
      : otherUser
        ? `@${otherUser.username}`
        : "Direct message";

  const liveButtonVisible = (conversation.kind === "dm" && Boolean(peerUserId)) || (conversation.kind === "group" && callPeerIds.length > 0);
  const liveDisabled = !anyPeerPresent || livePhase !== "idle";
  const liveTitle = !anyPeerPresent
    ? (isGroup ? "Live video requires at least one other member to be present (online)." : "Live video requires the other person to be present (online).")
    : (isGroup ? "Start a group live video call" : "Start a live video call");

  const inLive = livePhase !== "idle";

  return (
    <>
      <div className="detail-header thread-header">
        <button type="button" className="icon-btn mobile-back" onClick={onBack} aria-label="Back to conversations">
          <span className="material-symbols-outlined" aria-hidden="true">arrow_back</span>
        </button>
        <Avatar user={conversation.kind === "dm" ? otherUser : undefined} label={label} />
        <div className="thread-header-main">
          <h2 className="pane-title detail-title">{label}</h2>
          <p className="home-muted thread-subtitle">
            {conversation.kind === "dm" && peerPresent ? <span className="dot online" style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: "var(--live-green)", marginRight: 6, verticalAlign: "middle" }} /> : null}
            {headerNote}
            {conversation.kind === "dm" && peerPresent ? " · Active now" : ""}
          </p>
        </div>
        {liveButtonVisible && (
          <div className="thread-live-action">
            <button
              type="button"
              className="primary-button thread-live-button"
              onClick={() => void startOutgoingCall()}
              disabled={liveDisabled}
              aria-label={peerPresent ? "Start live video" : "Live video unavailable while peer is offline"}
              title={liveTitle}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }} aria-hidden="true">videocam</span>
              Live
            </button>
            {!peerPresent && <span className="thread-live-hint">requires presence</span>}
          </div>
        )}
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

      {liveError && livePhase === "idle" && (
        <p className="field-error thread-live-error" role="alert">{liveError}</p>
      )}

      <div className={`thread-shell theme-${theme}`} data-testid="thread-shell">
        <div className="thread-meta-row">
          <p className="home-muted thread-meta-text">
            {/* Presence is intentionally not fabricated (no live presence source wired here). */}
            {conversation.kind === "group" ? `${Math.max(members.length, 1)} members` : "Messages"}
            {wsStatus === "reconnecting" ? " · Reconnecting…" : wsStatus === "error" ? " · Connection issue" : ""}
          </p>
        </div>

        <div
          className="thread-messages"
          ref={listRef}
          aria-label="Messages"
          aria-live="polite"
          onScroll={() => {
            const el = listRef.current;
            if (!el) return;
            const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            shouldStickToBottomRef.current = distanceFromBottom < 80;
          }}
        >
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
            const chips = groupedReactions(msg.id);
            const menuOpen = reactionMenuMessageId === msg.id;
            const mine = myReaction(msg.id);
            return (
              <div key={msg.id} className={`message-row ${own ? "own" : "other"}`}>
                <div
                  className={`message-bubble ${own ? "own" : "other"}`}
                  onDoubleClick={() => void togglePersistentReaction(msg.id, "❤")}
                  onContextMenu={(e) => { e.preventDefault(); openReactionMenu(msg.id); }}
                  onPointerDown={() => onMessagePointerDown(msg.id)}
                  onPointerUp={clearLongPress}
                  onPointerLeave={clearLongPress}
                  onPointerCancel={clearLongPress}
                >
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
                  {msg.mediaId && (
                    <MediaView
                      mediaId={msg.mediaId}
                      label={msg.body?.trim() || "Media attachment"}
                    />
                  )}
                  {msg.body?.trim() ? (
                    <p className="message-body">{msg.body.trim()}</p>
                  ) : !msg.mediaId ? (
                    <p className="message-body">(media)</p>
                  ) : null}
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
                    <button
                      type="button"
                      className="message-reply-action heart-action"
                      onClick={() => void togglePersistentReaction(msg.id, "❤")}
                      aria-label={mine?.emoji === "❤" ? "Remove heart reaction" : "Heart react"}
                      aria-pressed={mine?.emoji === "❤"}
                    >
                      <span key={mine?.emoji === "❤" ? "on" : "off"} className="heart-icon" aria-hidden="true">
                        {mine?.emoji === "❤" ? "♥" : "♡"}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="message-reply-action"
                      onClick={() => openReactionMenu(msg.id)}
                      aria-label="More message actions"
                      aria-expanded={menuOpen}
                    >
                      ⋯
                    </button>
                  </div>

                  {chips.length > 0 && (
                    <div className="message-reactions" aria-label="Reactions">
                      {chips.map((c) => (
                        <button
                          key={c.emoji}
                          type="button"
                          className={`reaction-chip${c.mine ? " mine" : ""}`}
                          onClick={() => void togglePersistentReaction(msg.id, c.emoji)}
                          aria-label={`${c.emoji} reaction, ${c.count}${c.mine ? ", you reacted" : ""}`}
                          aria-pressed={c.mine}
                        >
                          <span aria-hidden="true">{c.emoji}</span>
                          <span className="reaction-count">{c.count}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {menuOpen && (
                    <div className="quick-react-bar" aria-label="Quick reactions">
                      {QUICK_REACTIONS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          className={`quick-react-btn${mine?.emoji === emoji ? " active" : ""}`}
                          onClick={() => { void togglePersistentReaction(msg.id, emoji); closeReactionMenu(); }}
                          aria-label={`React with ${emoji}`}
                          aria-pressed={mine?.emoji === emoji}
                        >
                          {emoji}
                        </button>
                      ))}
                      <div className="message-actions-menu" aria-label="Message actions">
                        <button type="button" className="msg-menu-btn" onClick={() => { startReply(msg); closeReactionMenu(); }}>Reply</button>
                        {msg.body?.trim() && (
                          <button type="button" className="msg-menu-btn" onClick={() => { void copyMessageText(msg); closeReactionMenu(); }}>Copy</button>
                        )}
                        {msg.mediaId && (
                          <button type="button" className="msg-menu-btn" onClick={() => { downloadMessageMedia(msg); closeReactionMenu(); }}>Download</button>
                        )}
                        <button type="button" className="msg-menu-btn" onClick={closeReactionMenu}>Close</button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {peerDraftList.map((d) => {
            const senderName = memberNames.get(d.senderId) ?? "Member";
            return (
              <div key={`draft-${d.senderId}`} className="message-row other">
                <div className="message-bubble other draft-ghost" aria-label={`${senderName} is typing`}>
                  {conversation.kind === "group" && <p className="message-sender">{senderName}</p>}
                  <p className="message-body">{d.text}</p>
                  <div className="message-meta">
                    <span className="message-time draft-ghost-label">typing…</span>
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
          {mediaError && <p className="field-error" role="alert">{mediaError}</p>}
          {mediaUpload && (
            <p className="home-muted media-upload-status" aria-live="polite">
              {mediaUpload.status === "uploading" ? "Uploading" : "Sending"} {mediaKindLabel(mediaUpload.kind).toLowerCase()}…
            </p>
          )}

          <div className="composer-attach-row" aria-label="Attach media">
            <input
              ref={photoInputRef}
              type="file"
              accept={MEDIA_ACCEPT.photo}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => void handleMediaPick("photo", e)}
            />
            <input
              ref={videoInputRef}
              type="file"
              accept={MEDIA_ACCEPT.video}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => void handleMediaPick("video", e)}
            />
            <input
              ref={voiceInputRef}
              type="file"
              accept={MEDIA_ACCEPT.voice}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => void handleMediaPick("voice", e)}
            />
            <button
              type="button"
              className="secondary-button composer-attach-button"
              onClick={() => photoInputRef.current?.click()}
              disabled={Boolean(mediaUpload) || sending}
              aria-label="Attach photo"
            >
              Photo
            </button>
            <button
              type="button"
              className="secondary-button composer-attach-button"
              onClick={() => videoInputRef.current?.click()}
              disabled={Boolean(mediaUpload) || sending}
              aria-label="Attach video"
            >
              Video
            </button>
            <button
              type="button"
              className="secondary-button composer-attach-button"
              onClick={() => voiceInputRef.current?.click()}
              disabled={Boolean(mediaUpload) || sending}
              aria-label="Attach voice note"
            >
              Voice note
            </button>
          </div>

          <div className="composer-row">
            <label className="sr-only" htmlFor={`composer-${conversation.id}`}>Message</label>
            <textarea
              id={`composer-${conversation.id}`}
              ref={composerRef}
              className="field-input composer-input"
              value={draft}
              onChange={(e) => handleLocalDraftChange(e.target.value)}
              onKeyDown={onComposerKeyDown}
              placeholder="Message..."
              rows={1}
              maxLength={4000}
            />
            <button
              type="button"
              className="primary-button composer-send"
              onClick={() => void handleSend()}
              disabled={sending || !draft.trim() || Boolean(mediaUpload)}
            >
              {sending ? "Sending..." : "Send"}
            </button>
          </div>
          <p className="home-muted composer-hint">Enter to send, Shift+Enter for a new line. Attach sends the file as a message.</p>
        </div>

        {inLive && (
          <div className="live-overlay" role="dialog" aria-label="Live video call">
            <div className={`live-remote-grid count-${Math.max(1, remoteTiles.length)}`}>
              {remoteTiles.length === 0 ? (
                <div className="live-remote-placeholder" aria-hidden="true">
                  <p className="live-remote-placeholder-text">
                    {livePhase === "outgoing" ? "Calling..." : livePhase === "incoming" ? "Incoming call..." : "Connecting video..."}
                  </p>
                </div>
              ) : (
                remoteTiles.map((tile) => (
                  <div key={tile.peerId} className="live-remote-tile">
                    <video
                      className="live-remote-video"
                      autoPlay
                      playsInline
                      muted={false}
                      ref={(el) => {
                        if (el && el.srcObject !== tile.stream) {
                          el.srcObject = tile.stream;
                          void el.play().catch(() => {});
                        }
                      }}
                    />
                    <div className="live-remote-label">
                      {memberNames.get(tile.peerId) ?? "Member"}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="live-topbar">
              <div className="live-topbar-left">
                <p className="live-topbar-title">{label}</p>
                <p className="live-topbar-status">
                  {livePhase === "outgoing" && "Ringing"}
                  {livePhase === "incoming" && "Incoming video call"}
                  {livePhase === "connecting" && "Connecting"}
                  {livePhase === "live" && "Live"}
                </p>
              </div>
              <button type="button" className="live-end-button" onClick={hangUp}>
                {livePhase === "outgoing" ? "Cancel" : "End"}
              </button>
            </div>

            {liveError && <p className="live-error" role="alert">{liveError}</p>}

            <video
              ref={localVideoRef}
              className="live-local-pip"
              autoPlay
              playsInline
              muted
            />

            {livePhase === "incoming" && incomingInvite && (
              <div className="live-incoming-actions" aria-label="Incoming call actions">
                <button type="button" className="primary-button live-accept-button" onClick={() => void acceptIncomingCall()}>
                  Accept
                </button>
                <button type="button" className="secondary-button live-decline-button" onClick={declineIncomingCall}>
                  Decline
                </button>
              </div>
            )}

            <div className="live-messages" aria-label="Messages during call">
              {messages.slice(-6).map((msg) => {
                const own = msg.senderId === me.id;
                const senderName = own ? "You" : memberNames.get(msg.senderId) ?? "Member";
                return (
                  <div key={msg.id} className={`live-message ${own ? "own" : "other"}`}>
                    <span className="live-message-sender">{senderName}:</span>{" "}
                    <span className="live-message-body">{msg.body?.trim() || "(media)"}</span>
                  </div>
                );
              })}
              {peerDraftList.map((d) => {
                const senderName = memberNames.get(d.senderId) ?? "Member";
                return (
                  <div key={`live-draft-${d.senderId}`} className="live-message other live-message-draft">
                    <span className="live-message-sender">{senderName}:</span>{" "}
                    <span className="live-message-body">{d.text}</span>
                    <span className="live-draft-tag"> typing…</span>
                  </div>
                );
              })}
            </div>

            {liveReactions.length > 0 && (
              <div className="live-reaction-bursts" aria-hidden="true">
                {liveReactions.map((r) => (
                  <span key={r.id} className="live-reaction-burst">
                    {r.reaction}
                  </span>
                ))}
              </div>
            )}

            <div className="live-composer">
              <label className="sr-only" htmlFor={`live-composer-${conversation.id}`}>Message</label>
              <div className="live-reaction-bar" aria-label="Live reactions">
                {QUICK_LIVE_REACTIONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    className="live-reaction-button"
                    onClick={() => {
                      if (livePhaseRef.current === "idle" || !sessionIdRef.current) return;
                      const nonce = crypto.randomUUID();
                      emitLiveReactionBurst(me.id, r);
                      sendEphemeral({
                        type: "reaction:live",
                        conversationId: conversation.id,
                        sessionId: sessionIdRef.current,
                        senderId: me.id,
                        reaction: r,
                        nonce,
                      });
                    }}
                    aria-label={`Send ${r} reaction`}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <div className="live-composer-row">
                <textarea
                  id={`live-composer-${conversation.id}`}
                  className="field-input live-composer-input"
                  value={draft}
                  onChange={(e) => handleLocalDraftChange(e.target.value)}
                  onKeyDown={onComposerKeyDown}
                  placeholder="Message..."
                  rows={1}
                  maxLength={4000}
                />
                <button
                  type="button"
                  className="primary-button live-send-button"
                  onClick={() => void handleSend()}
                  disabled={sending || !draft.trim()}
                >
                  {sending ? "Sending..." : "Send"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
