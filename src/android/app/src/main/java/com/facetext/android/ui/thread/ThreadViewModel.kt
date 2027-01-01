package com.facetext.android.ui.thread

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.facetext.android.data.api.FaceTextApi
import com.facetext.android.data.api.MediaClient
import com.facetext.android.data.api.PickedMedia
import com.facetext.android.data.model.ConversationKind
import com.facetext.android.data.model.CreateMediaIntentRequest
import com.facetext.android.data.model.MarkReadRequest
import com.facetext.android.data.model.MessageDTO
import com.facetext.android.data.model.ReactionDTO
import com.facetext.android.data.model.SendMessageRequest
import com.facetext.android.data.model.SetReactionRequest
import com.facetext.android.data.thread.ThreadThemeId
import com.facetext.android.data.thread.ThreadThemeStore
import com.facetext.android.data.auth.TokenStore
import com.facetext.android.data.model.DraftClearEvent
import com.facetext.android.data.model.DraftUpdateEvent
import com.facetext.android.data.model.IceCandidateSignal
import com.facetext.android.data.model.LiveAcceptEvent
import com.facetext.android.data.model.LiveDeclineEvent
import com.facetext.android.data.model.LiveEndEvent
import com.facetext.android.data.model.LiveInviteEvent
import com.facetext.android.data.model.MessageCreatedEvent
import com.facetext.android.data.model.PresenceState
import com.facetext.android.data.model.PresenceUpdateEvent
import com.facetext.android.data.model.ReactionLiveEvent
import com.facetext.android.data.model.ReactionUpdatedEvent
import com.facetext.android.data.model.SignalAnswerEvent
import com.facetext.android.data.model.SignalIceEvent
import com.facetext.android.data.model.SignalOfferEvent
import com.facetext.android.data.model.WsEventTypes
import com.facetext.android.data.model.decodeWsEvent
import com.facetext.android.data.model.parseWsType
import com.facetext.android.data.ws.WsClient
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class ThreadMeta(
    val conversationId: String,
    val kind: ConversationKind,
    val label: String,
    val avatarUrl: String? = null,
    // DM peer; used for 1:1 live presence/invite (Ticket 19). Null for groups/unknown.
    val peerUserId: String? = null,
)

data class MediaEntry(
    val localPath: String? = null,
    val mimeType: String? = null,
    val loading: Boolean = false,
    val error: String? = null,
)

data class ThreadUiState(
    val loading: Boolean = true,
    val loadingOlder: Boolean = false,
    val sending: Boolean = false,
    val uploading: Boolean = false,
    val error: String? = null,
    val sendError: String? = null,
    val uploadError: String? = null,
    val messages: List<MessageDTO> = emptyList(), // oldest -> newest
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
    val draft: String = "",
    val replyTo: MessageDTO? = null,
    val theme: ThreadThemeId = ThreadThemeId.MINT,
    val myUserId: String = "",
    val media: Map<String, MediaEntry> = emptyMap(),
    val reactionsByMessage: Map<String, List<ReactionDTO>> = emptyMap(),
    val live: LiveCallUiState = LiveCallUiState(),
)

class ThreadViewModel(
    private val api: FaceTextApi,
    private val mediaClient: MediaClient,
    private val themeStore: ThreadThemeStore,
    private val meta: ThreadMeta,
    private val myUserId: String,
    tokenStore: TokenStore,
) : ViewModel() {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; encodeDefaults = true }
    private val wsClient = WsClient(tokenStore)
    private val transport: LiveCallTransport = NoopLiveCallTransport() // seam: real WebRTC SDK not added
    private val transportReady: Boolean = transport !is NoopLiveCallTransport

    private val _state = MutableStateFlow(
        ThreadUiState(
            myUserId = myUserId,
            theme = themeStore.get(meta.conversationId),
            live = LiveCallUiState(peerUserId = meta.peerUserId, transportReady = transportReady),
        )
    )
    val state: StateFlow<ThreadUiState> = _state.asStateFlow()

    private var lastDraftSent: String? = null
    private var localDraftSeq: Long = 0
    private var draftThrottleJob: Job? = null
    private val peerDraftSeq = mutableMapOf<String, Long>()
    private val peerDraftExpiryJobs = mutableMapOf<String, Job>()

    // WS reconnect state (confined to viewModelScope/main dispatcher).
    private var wsReconnectJob: Job? = null
    private var wsReconnectAttempt = 0
    private var wsEverConnected = false
    private var wsNeedsResync = false
    private var wsClosed = false
    private var wsScreenWanted = false
    private var wsConnectGeneration = 0L

    init {
        transport.setIceCandidateHandler { candidate, sdpMid, sdpMLineIndex ->
            val live = _state.value.live
            val sid = live.sessionId ?: return@setIceCandidateHandler
            val to = live.peerUserId ?: return@setIceCandidateHandler
            viewModelScope.launch {
                sendWs(
                    SignalIceEvent(
                        conversationId = meta.conversationId,
                        sessionId = sid,
                        fromUserId = myUserId,
                        toUserId = to,
                        candidate = IceCandidateSignal(candidate = candidate, sdpMid = sdpMid, sdpMLineIndex = sdpMLineIndex),
                    )
                )
            }
        }
        refresh()
        markRead()
    }

    fun refresh() {
        viewModelScope.launch {
            _state.update { it.copy(loading = true, error = null) }
            try {
                val page = api.conversationMessages(meta.conversationId, limit = PAGE_SIZE)
                val items = page.items.asReversed() // server: newest-first -> oldest-first
                _state.update {
                    it.copy(
                        loading = false,
                        messages = dedupeById(items),
                        nextCursor = page.nextCursor,
                        hasMore = page.nextCursor != null,
                        error = null,
                    )
                }
                refreshReactions()
            } catch (_: Exception) {
                _state.update { it.copy(loading = false, error = "Could not load messages.") }
            }
        }
    }

    fun loadOlder() {
        val s = _state.value
        val cursor = s.nextCursor ?: return
        if (s.loading || s.loadingOlder) return
        viewModelScope.launch {
            _state.update { it.copy(loadingOlder = true, error = null) }
            try {
                val page = api.conversationMessages(meta.conversationId, cursor = cursor, limit = PAGE_SIZE)
                val older = page.items.asReversed()
                _state.update { cur ->
                    val merged = dedupeById(older + cur.messages)
                    cur.copy(
                        loadingOlder = false,
                        messages = merged,
                        nextCursor = page.nextCursor,
                        hasMore = page.nextCursor != null,
                    )
                }
            } catch (_: Exception) {
                _state.update { it.copy(loadingOlder = false, error = "Could not load older messages.") }
            }
        }
    }

    fun onDraftChange(value: String) {
        _state.update { it.copy(draft = value, sendError = null) }
        // Ephemeral draft relay is active only during a live session.
        val live = _state.value.live
        if (live.phase != LivePhase.IDLE && live.sessionId != null) scheduleDraftUpdate(value)
    }

    fun setReplyTo(message: MessageDTO?) = _state.update { it.copy(replyTo = message) }

    fun clearReply() = _state.update { it.copy(replyTo = null) }

    fun setTheme(theme: ThreadThemeId) {
        themeStore.set(meta.conversationId, theme)
        _state.update { it.copy(theme = theme) }
    }

    private data class PendingSend(val clientMessageId: String, val body: String, val replyToId: String?)
    private var pendingSend: PendingSend? = null

    private data class PendingMediaSend(
        val uri: String,
        val sizeBytes: Long,
        val mimeType: String,
        val clientMessageId: String,
        val completedMediaId: String? = null,
        val replyToId: String? = null,
    )
    private var pendingMediaSend: PendingMediaSend? = null

    fun send() {
        val s = _state.value
        val body = s.draft.trim()
        if (body.isEmpty() || s.sending) return
        val replyToId = s.replyTo?.id
        val pending = pendingSend
        val clientMessageId = if (pending != null && pending.body == body && pending.replyToId == replyToId) {
            pending.clientMessageId
        } else {
            UUID.randomUUID().toString().also { pendingSend = PendingSend(it, body, replyToId) }
        }
        if (s.live.phase != LivePhase.IDLE && s.live.sessionId != null) sendDraftClear("sent")
        _state.update { it.copy(sending = true, sendError = null) }
        viewModelScope.launch {
            try {
                val created = api.sendMessage(
                    SendMessageRequest(
                        conversationId = meta.conversationId,
                        clientMessageId = clientMessageId,
                        body = body,
                        mediaId = null,
                        replyToMessageId = replyToId,
                    )
                )
                pendingSend = null
                _state.update { cur ->
                    val merged = dedupeById(cur.messages + created)
                    cur.copy(
                        sending = false,
                        draft = "",
                        replyTo = null,
                        messages = merged,
                        sendError = null,
                    )
                }
                markRead()
            } catch (_: Exception) {
                _state.update { it.copy(sending = false, sendError = "Message not sent. Try again.") }
            }
        }
    }

    fun clearUploadError() = _state.update { it.copy(uploadError = null) }

    fun reportUploadError(message: String) = _state.update { it.copy(uploadError = message) }

    fun readPickedMedia(uri: Uri): PickedMedia = mediaClient.readPickedMedia(uri)

    fun cachedMedia(mediaId: String): Pair<File, String>? {
        val entry = _state.value.media[mediaId] ?: return null
        val path = entry.localPath ?: return null
        val mime = entry.mimeType ?: "application/octet-stream"
        val file = File(path)
        return if (file.isFile) file to mime else null
    }

    fun sendMedia(picked: PickedMedia) {
        val s = _state.value
        if (s.sending || s.uploading) return
        val replyToId = s.replyTo?.id
        val keyUri = picked.uri.toString()
        val existing = pendingMediaSend
        val pending = if (
            existing != null &&
            existing.uri == keyUri &&
            existing.sizeBytes == picked.sizeBytes &&
            existing.mimeType == picked.mimeType &&
            existing.replyToId == replyToId
        ) {
            existing
        } else {
            PendingMediaSend(
                uri = keyUri,
                sizeBytes = picked.sizeBytes,
                mimeType = picked.mimeType,
                clientMessageId = UUID.randomUUID().toString(),
                replyToId = replyToId,
            ).also { pendingMediaSend = it }
        }
        val clientMessageId = pending.clientMessageId
        _state.update { it.copy(uploading = true, uploadError = null, sendError = null) }
        viewModelScope.launch {
            try {
                val mediaId = pending.completedMediaId ?: run {
                    val intent = api.createMediaIntent(
                        CreateMediaIntentRequest(
                            kind = picked.kind,
                            mimeType = picked.mimeType,
                            sizeBytes = picked.sizeBytes,
                            conversationId = meta.conversationId,
                        )
                    )
                    withContext(Dispatchers.IO) {
                        mediaClient.upload(intent.upload.url, intent.upload.headers, picked.mimeType, picked.uri, picked.sizeBytes)
                    }
                    val completed = api.completeMedia(intent.media.id)
                    completed.media.id.also { id ->
                        pendingMediaSend = pending.copy(completedMediaId = id)
                    }
                }
                val created = api.sendMessage(
                    SendMessageRequest(
                        conversationId = meta.conversationId,
                        clientMessageId = clientMessageId,
                        body = null,
                        mediaId = mediaId,
                        replyToMessageId = replyToId,
                    )
                )
                pendingMediaSend = null
                _state.update { cur ->
                    cur.copy(
                        uploading = false,
                        replyTo = null,
                        messages = dedupeById(cur.messages + created),
                        uploadError = null,
                    )
                }
                markRead()
            } catch (_: Exception) {
                _state.update { it.copy(uploading = false, uploadError = "Could not send media. Try again.") }
            }
        }
    }

    fun ensureMedia(mediaId: String) {
        val cur = _state.value.media[mediaId]
        if (cur?.localPath != null || cur?.loading == true) return
        _state.update { it.copy(media = it.media + (mediaId to MediaEntry(loading = true))) }
        viewModelScope.launch {
            try {
                val dl = withContext(Dispatchers.IO) { mediaClient.downloadToCache(mediaId) }
                _state.update {
                    it.copy(media = it.media + (mediaId to MediaEntry(localPath = dl.file.absolutePath, mimeType = dl.mimeType)))
                }
            } catch (_: Exception) {
                _state.update {
                    it.copy(media = it.media + (mediaId to MediaEntry(error = "Could not load media.")))
                }
            }
        }
    }

    fun refreshReactions() {
        viewModelScope.launch { fetchReactions() }
    }

    private suspend fun fetchReactions() {
        try {
            val res = api.conversationReactions(meta.conversationId)
            _state.update { it.copy(reactionsByMessage = groupReactions(res.items)) }
        } catch (_: Exception) {
            // Non-fatal: keep existing reactions; thread remains usable.
        }
    }

    fun toggleHeart(messageId: String) {
        setReaction(messageId, "❤")
    }

    fun setReaction(messageId: String, emoji: String) {
        val mine = myReaction(messageId)
        if (mine?.emoji == emoji) {
            clearReactionOptimistic(messageId)
        } else {
            setReactionOptimistic(messageId, emoji)
        }
    }

    fun myReaction(messageId: String): ReactionDTO? =
        _state.value.reactionsByMessage[messageId].orEmpty().firstOrNull { it.userId == myUserId }

    private fun setReactionOptimistic(messageId: String, emoji: String) {
        val before = _state.value.reactionsByMessage
        val mine = myReaction(messageId)
        val optimistic = ReactionDTO(
            messageId = messageId,
            userId = myUserId,
            emoji = emoji,
            createdAt = mine?.createdAt ?: Instant.now().toString(),
        )
        val next = before.toMutableMap()
        val list = next[messageId].orEmpty().filterNot { it.userId == myUserId } + optimistic
        next[messageId] = list
        _state.update { it.copy(reactionsByMessage = next) }
        viewModelScope.launch {
            try {
                val res = api.setReaction(messageId, SetReactionRequest(emoji = emoji))
                _state.update { s ->
                    val m = s.reactionsByMessage.toMutableMap()
                    val cur = m[messageId].orEmpty().filterNot { it.userId == myUserId } + res.reaction
                    m[messageId] = cur
                    s.copy(reactionsByMessage = m)
                }
            } catch (_: Exception) {
                _state.update { it.copy(reactionsByMessage = before) }
                fetchReactions()
            }
        }
    }

    private fun clearReactionOptimistic(messageId: String) {
        val before = _state.value.reactionsByMessage
        val next = before.toMutableMap()
        val list = before[messageId].orEmpty().filterNot { it.userId == myUserId }
        if (list.isEmpty()) next.remove(messageId) else next[messageId] = list
        _state.update { it.copy(reactionsByMessage = next) }
        viewModelScope.launch {
            try {
                api.clearReaction(messageId)
                fetchReactions()
            } catch (_: Exception) {
                _state.update { it.copy(reactionsByMessage = before) }
                fetchReactions()
            }
        }
    }

    fun markRead() {
        viewModelScope.launch {
            try {
                api.markConversationRead(meta.conversationId, MarkReadRequest())
            } catch (_: Exception) {
                // Non-fatal: read marker is best-effort; avoid noisy UI.
            }
        }
    }

    fun messageById(id: String?): MessageDTO? {
        if (id == null) return null
        return _state.value.messages.firstOrNull { it.id == id }
    }

    // --- Live (Ticket 19, video-only, source scaffold) -----------------------

    fun startLiveCall() {
        val peer = meta.peerUserId ?: return
        val live = _state.value.live
        if (live.phase != LivePhase.IDLE || !live.peerPresent) return
        if (!transportReady) {
            _state.update { it.copy(live = it.live.copy(error = "Video calls unavailable (WebRTC transport not installed).")) }
            return
        }
        val sessionId = UUID.randomUUID().toString()
        _state.update { it.copy(live = it.live.copy(phase = LivePhase.OUTGOING, sessionId = sessionId, peerUserId = peer, error = null)) }
        sendWs(LiveInviteEvent(conversationId = meta.conversationId, sessionId = sessionId, fromUserId = myUserId, toUserIds = listOf(peer)))
    }

    fun acceptLiveCall() {
        val live = _state.value.live
        val sessionId = live.sessionId ?: return
        if (live.phase != LivePhase.INCOMING) return
        if (!transportReady) {
            _state.update { it.copy(live = it.live.copy(error = "Video calls unavailable (WebRTC transport not installed).")) }
            // Decline so peer is not left hanging.
            sendWs(LiveDeclineEvent(conversationId = meta.conversationId, sessionId = sessionId, fromUserId = myUserId, reason = "busy"))
            cleanupLive(resetPhase = true)
            return
        }
        _state.update { it.copy(live = it.live.copy(phase = LivePhase.CONNECTING, error = null)) }
        sendWs(LiveAcceptEvent(conversationId = meta.conversationId, sessionId = sessionId, fromUserId = myUserId))
        // Real capture/answer requires a wired transport implementation.
    }

    fun declineLiveCall() {
        val live = _state.value.live
        val sessionId = live.sessionId ?: return
        sendWs(LiveDeclineEvent(conversationId = meta.conversationId, sessionId = sessionId, fromUserId = myUserId, reason = "declined"))
        cleanupLive(resetPhase = true)
    }

    fun endLiveCall(reason: String = "ended-by-user") {
        val live = _state.value.live
        val sessionId = live.sessionId
        if (sessionId != null) {
            sendDraftClear("session-ended")
            sendWs(LiveEndEvent(conversationId = meta.conversationId, sessionId = sessionId, fromUserId = myUserId, reason = reason))
        }
        cleanupLive(resetPhase = true)
    }

    fun sendLiveReaction(reaction: String = "❤") {
        val live = _state.value.live
        val sessionId = live.sessionId ?: return
        if (live.phase != LivePhase.LIVE && live.phase != LivePhase.CONNECTING && live.phase != LivePhase.OUTGOING) return
        val nonce = UUID.randomUUID().toString()
        sendWs(ReactionLiveEvent(conversationId = meta.conversationId, sessionId = sessionId, senderId = myUserId, reaction = reaction, nonce = nonce))
        appendLocalReaction(myUserId, reaction)
    }

    fun onScreenVisible() {
        if (wsClosed || wsScreenWanted) return
        wsScreenWanted = true
        // Disconnected while hidden misses events; resync on (re)connect.
        if (wsEverConnected) wsNeedsResync = true
        connectWs()
    }

    fun onScreenHidden() {
        if (wsClosed) return
        wsScreenWanted = false
        wsReconnectJob?.cancel()
        wsReconnectJob = null
        // Invalidate in-flight callbacks from the socket we are about to close.
        wsConnectGeneration++
        // Missed events while hidden; resync on next visible connect.
        if (wsEverConnected) wsNeedsResync = true
        wsClient.close()
    }

    private fun connectWs() {
        if (wsClosed || !wsScreenWanted) return
        wsReconnectJob?.cancel()
        wsReconnectJob = null
        val connId = ++wsConnectGeneration
        wsClient.connect(object : WsClient.Listener {
            override fun onOpen() {
                viewModelScope.launch { if (connId == wsConnectGeneration) onWsOpen() }
            }

            override fun onMessage(text: String) {
                // Confine mutable WS state to main dispatcher.
                viewModelScope.launch { if (connId == wsConnectGeneration) handleWsMessage(text) }
            }

            override fun onClosed() {
                viewModelScope.launch { if (connId == wsConnectGeneration) onWsClosed() }
            }

            override fun onFailure(t: Throwable) {
                viewModelScope.launch { if (connId == wsConnectGeneration) onWsFailure() }
            }
        })
    }

    private fun onWsOpen() {
        val needsResync = wsNeedsResync
        wsEverConnected = true
        wsNeedsResync = false
        wsReconnectAttempt = 0
        wsReconnectJob?.cancel()
        wsReconnectJob = null
        if (needsResync) {
            // Resync after (re)connect to avoid missing events during disconnect.
            refresh()
            markRead()
        }
    }

    private fun onWsClosed() {
        if (wsClosed) return
        wsNeedsResync = true
        if (wsScreenWanted) scheduleWsReconnect()
    }

    private fun onWsFailure() {
        if (wsClosed) return
        wsNeedsResync = true
        if (wsScreenWanted) {
            scheduleWsReconnect()
            // Keep UI usable; refresh once as a best-effort resync signal.
            if (wsEverConnected) refresh()
        }
    }

    private fun scheduleWsReconnect() {
        if (wsClosed || !wsScreenWanted || wsReconnectJob?.isActive == true) return
        val delayMs = (1000L * (1L shl wsReconnectAttempt.coerceAtMost(4))).coerceAtMost(16_000L)
        wsReconnectAttempt++
        wsReconnectJob = viewModelScope.launch {
            delay(delayMs)
            if (!wsClosed && wsScreenWanted) connectWs()
        }
    }

    private fun handleWsMessage(raw: String) {
        val type = parseWsType(json, raw) ?: return
        try {
            when (type) {
                WsEventTypes.PRESENCE_UPDATE -> {
                    val ev = decodeWsEvent<PresenceUpdateEvent>(json, raw)
                    if (ev.conversationId != meta.conversationId) return
                    if (ev.userId == meta.peerUserId) {
                        val present = ev.state == PresenceState.ONLINE
                        _state.update { it.copy(live = it.live.copy(peerPresent = present)) }
                        if (!present && _state.value.live.phase == LivePhase.OUTGOING) {
                            _state.update { it.copy(live = it.live.copy(error = "Peer went offline.")) }
                        }
                    }
                }
                WsEventTypes.LIVE_INVITE -> {
                    val ev = decodeWsEvent<LiveInviteEvent>(json, raw)
                    if (ev.conversationId != meta.conversationId) return
                    val live = _state.value.live
                    if (!transportReady) {
                        sendWs(LiveDeclineEvent(conversationId = ev.conversationId, sessionId = ev.sessionId, fromUserId = myUserId, reason = "busy"))
                        return
                    }
                    if (live.phase != LivePhase.IDLE) {
                        if (ev.sessionId != live.sessionId) {
                            sendWs(LiveDeclineEvent(conversationId = ev.conversationId, sessionId = ev.sessionId, fromUserId = myUserId, reason = "busy"))
                        }
                        return
                    }
                    _state.update { it.copy(live = it.live.copy(phase = LivePhase.INCOMING, sessionId = ev.sessionId, peerUserId = ev.fromUserId, error = null)) }
                }
                WsEventTypes.LIVE_ACCEPT -> {
                    val ev = decodeWsEvent<LiveAcceptEvent>(json, raw)
                    if (ev.conversationId != meta.conversationId || ev.sessionId != _state.value.live.sessionId) return
                    if (_state.value.live.phase == LivePhase.OUTGOING) {
                        _state.update { it.copy(live = it.live.copy(phase = LivePhase.CONNECTING)) }
                        // Offer creation requires WebRTC SDK; seam reports honest state.
                        fetchRtcConfigForSession()
                    }
                }
                WsEventTypes.LIVE_DECLINE -> {
                    val ev = decodeWsEvent<LiveDeclineEvent>(json, raw)
                    if (ev.conversationId != meta.conversationId || ev.sessionId != _state.value.live.sessionId) return
                    _state.update { it.copy(live = it.live.copy(error = "Call declined.")) }
                    cleanupLive(resetPhase = true)
                }
                WsEventTypes.LIVE_END -> {
                    val ev = decodeWsEvent<LiveEndEvent>(json, raw)
                    if (ev.conversationId != meta.conversationId || ev.sessionId != _state.value.live.sessionId) return
                    cleanupLive(resetPhase = true)
                }
                WsEventTypes.SIGNAL_OFFER, WsEventTypes.SIGNAL_ANSWER, WsEventTypes.SIGNAL_ICE -> {
                    handleSignal(type, raw)
                }
                WsEventTypes.DRAFT_UPDATE -> {
                    val ev = decodeWsEvent<DraftUpdateEvent>(json, raw)
                    if (ev.conversationId != meta.conversationId) return
                    val sid = _state.value.live.sessionId ?: return
                    if (ev.sessionId != sid || ev.senderId == myUserId) return
                    val last = peerDraftSeq[ev.senderId] ?: -1L
                    if (ev.seq <= last) return
                    peerDraftSeq[ev.senderId] = ev.seq
                    upsertPeerDraft(ev.senderId, ev.seq, ev.text)
                }
                WsEventTypes.DRAFT_CLEAR -> {
                    val ev = decodeWsEvent<DraftClearEvent>(json, raw)
                    if (ev.conversationId != meta.conversationId) return
                    val sid = _state.value.live.sessionId ?: return
                    if (ev.sessionId != sid) return
                    removePeerDraft(ev.senderId)
                }
                WsEventTypes.REACTION_LIVE -> {
                    val ev = decodeWsEvent<ReactionLiveEvent>(json, raw)
                    if (ev.conversationId != meta.conversationId) return
                    val sid = _state.value.live.sessionId ?: return
                    if (ev.sessionId != sid) return
                    appendLocalReaction(ev.senderId, ev.reaction)
                }
                WsEventTypes.REACTION_UPDATED -> {
                    val ev = decodeWsEvent<ReactionUpdatedEvent>(json, raw)
                    if (ev.conversationId != meta.conversationId) return
                    _state.update { s ->
                        val next = s.reactionsByMessage.toMutableMap()
                        val list = next[ev.messageId].orEmpty().filterNot { it.userId == ev.userId }
                        if (ev.emoji == null) {
                            if (list.isEmpty()) next.remove(ev.messageId) else next[ev.messageId] = list
                        } else {
                            next[ev.messageId] = list + ReactionDTO(
                                messageId = ev.messageId,
                                userId = ev.userId,
                                emoji = ev.emoji,
                                createdAt = ev.createdAt,
                            )
                        }
                        s.copy(reactionsByMessage = next)
                    }
                }
                WsEventTypes.MESSAGE_CREATED -> {
                    val ev = decodeWsEvent<MessageCreatedEvent>(json, raw)
                    val msg = ev.message
                    if (msg.conversationId != meta.conversationId) return
                    val dto = MessageDTO(
                        id = msg.id,
                        conversationId = msg.conversationId,
                        senderId = msg.senderId,
                        clientMessageId = msg.clientMessageId,
                        body = msg.text,
                        mediaId = msg.mediaId,
                        replyToMessageId = msg.replyToMessageId,
                        createdAt = msg.createdAt,
                    )
                    _state.update { cur -> cur.copy(messages = dedupeById(cur.messages + dto)) }
                    if (msg.senderId != myUserId) markRead()
                }
                else -> Unit // other events ignored
            }
        } catch (_: Exception) {
            // Malformed/unexpected frame; ignore (never log payload).
        }
    }

    private fun handleSignal(type: String, raw: String) {
        val live = _state.value.live
        val sessionId = live.sessionId ?: return
        // Validate session/recipient; never log SDP/ICE.
        when (type) {
            WsEventTypes.SIGNAL_OFFER -> {
                val ev = decodeWsEvent<SignalOfferEvent>(json, raw)
                if (ev.conversationId != meta.conversationId || ev.sessionId != sessionId || ev.toUserId != myUserId) return
                // Real answer requires WebRTC SDK; record that signaling arrived.
                _state.update { it.copy(live = it.live.copy(error = "Received offer; WebRTC SDK needed to answer.")) }
                fetchRtcConfigForSession()
            }
            WsEventTypes.SIGNAL_ANSWER -> {
                val ev = decodeWsEvent<SignalAnswerEvent>(json, raw)
                if (ev.conversationId != meta.conversationId || ev.sessionId != sessionId || ev.toUserId != myUserId) return
                // Real setRemoteDescription requires WebRTC SDK.
            }
            WsEventTypes.SIGNAL_ICE -> {
                val ev = decodeWsEvent<SignalIceEvent>(json, raw)
                if (ev.conversationId != meta.conversationId || ev.sessionId != sessionId || ev.toUserId != myUserId) return
                // Real addIceCandidate requires WebRTC SDK.
            }
        }
    }

    private fun fetchRtcConfigForSession() {
        viewModelScope.launch {
            try {
                api.rtcConfig() // fetched for future transport; credentials not logged.
                // Transport seam would consume config here.
            } catch (_: Exception) {
                // Non-fatal in scaffold; real call setup would surface this.
            }
        }
    }

    private fun scheduleDraftUpdate(text: String) {
        val sid = _state.value.live.sessionId ?: return
        draftThrottleJob?.cancel()
        draftThrottleJob = viewModelScope.launch {
            delay(DRAFT_THROTTLE_MS)
            val current = _state.value.draft
            if (current.isBlank()) {
                sendDraftClear("deleted")
                return@launch
            }
            if (lastDraftSent == current) return@launch
            val seq = ++localDraftSeq
            lastDraftSent = current
            sendWs(DraftUpdateEvent(conversationId = meta.conversationId, sessionId = sid, senderId = myUserId, seq = seq, text = current))
        }
    }

    private fun sendDraftClear(reason: String) {
        draftThrottleJob?.cancel()
        val sid = _state.value.live.sessionId ?: return
        if (lastDraftSent == null && reason != "session-ended" && reason != "disconnected") return
        lastDraftSent = null
        sendWs(DraftClearEvent(conversationId = meta.conversationId, sessionId = sid, senderId = myUserId, reason = reason))
    }

    private fun upsertPeerDraft(senderId: String, seq: Long, text: String) {
        val draft = LivePeerDraft(senderId = senderId, seq = seq, text = text, updatedAtMs = System.currentTimeMillis())
        _state.update { s ->
            val rest = s.live.peerDrafts.filterNot { it.senderId == senderId }
            s.copy(live = s.live.copy(peerDrafts = (rest + draft).sortedBy { it.senderId }))
        }
        peerDraftExpiryJobs.remove(senderId)?.cancel()
        peerDraftExpiryJobs[senderId] = viewModelScope.launch {
            delay(DRAFT_EXPIRY_MS)
            removePeerDraft(senderId)
        }
    }

    private fun removePeerDraft(senderId: String) {
        peerDraftExpiryJobs.remove(senderId)?.cancel()
        _state.update { s -> s.copy(live = s.live.copy(peerDrafts = s.live.peerDrafts.filterNot { it.senderId == senderId })) }
    }

    private fun clearAllPeerDrafts() {
        peerDraftExpiryJobs.values.forEach { it.cancel() }
        peerDraftExpiryJobs.clear()
        peerDraftSeq.clear()
        _state.update { s -> s.copy(live = s.live.copy(peerDrafts = emptyList())) }
    }

    private fun appendLocalReaction(senderId: String, reaction: String) {
        val burst = LiveReactionBurst(id = UUID.randomUUID().toString(), senderId = senderId, reaction = reaction, createdAtMs = System.currentTimeMillis())
        _state.update { s -> s.copy(live = s.live.copy(reactions = (s.live.reactions + burst).takeLast(12))) }
        viewModelScope.launch {
            delay(REACTION_TTL_MS)
            _state.update { s -> s.copy(live = s.live.copy(reactions = s.live.reactions.filterNot { it.id == burst.id })) }
        }
    }

    private fun cleanupLive(resetPhase: Boolean) {
        draftThrottleJob?.cancel()
        lastDraftSent = null
        localDraftSeq = 0
        clearAllPeerDrafts()
        runCatching { transport.close() } // no-op in scaffold; real transport would stop camera+PC.
        _state.update { s ->
            s.copy(
                live = s.live.copy(
                    phase = if (resetPhase) LivePhase.IDLE else s.live.phase,
                    sessionId = null,
                    hasRemoteVideo = false,
                    hasLocalVideo = false,
                    reactions = emptyList(),
                    transportReady = transportReady,
                )
            )
        }
    }

    private fun sendWs(event: Any) {
        val raw = when (event) {
            is LiveInviteEvent -> json.encodeToString(event)
            is LiveAcceptEvent -> json.encodeToString(event)
            is LiveDeclineEvent -> json.encodeToString(event)
            is LiveEndEvent -> json.encodeToString(event)
            is SignalOfferEvent -> json.encodeToString(event)
            is SignalAnswerEvent -> json.encodeToString(event)
            is SignalIceEvent -> json.encodeToString(event)
            is DraftUpdateEvent -> json.encodeToString(event)
            is DraftClearEvent -> json.encodeToString(event)
            is ReactionLiveEvent -> json.encodeToString(event)
            else -> return
        }
        // Do not log raw: may contain signaling/draft payloads.
        wsClient.send(raw)
    }

    override fun onCleared() {
        wsClosed = true
        wsReconnectJob?.cancel()
        wsReconnectJob = null
        if (_state.value.live.phase != LivePhase.IDLE) {
            // Best-effort end; avoids stranding peer.
            val sid = _state.value.live.sessionId
            if (sid != null) {
                sendDraftClear("disconnected")
                sendWs(LiveEndEvent(conversationId = meta.conversationId, sessionId = sid, fromUserId = myUserId, reason = "disconnected"))
            }
        }
        cleanupLive(resetPhase = true)
        wsClient.close()
        super.onCleared()
    }

    companion object {
        private const val PAGE_SIZE = 30
        private const val DRAFT_THROTTLE_MS = 120L
        private const val DRAFT_EXPIRY_MS = 4000L
        private const val REACTION_TTL_MS = 2200L

        fun factory(
            api: FaceTextApi,
            mediaClient: MediaClient,
            themeStore: ThreadThemeStore,
            meta: ThreadMeta,
            myUserId: String,
            tokenStore: TokenStore,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T =
                ThreadViewModel(api, mediaClient, themeStore, meta, myUserId, tokenStore) as T
        }
    }
}

private fun dedupeById(items: List<MessageDTO>): List<MessageDTO> {
    val seen = LinkedHashSet<String>()
    val out = ArrayList<MessageDTO>(items.size)
    for (m in items) {
        if (seen.add(m.id)) out.add(m)
    }
    // Keep chronological order (oldest -> newest) if callers pass mixed chunks.
    return out.sortedWith(compareBy<MessageDTO> { parseInstantOrEpoch(it.createdAt) }.thenBy { it.id })
}

private fun parseInstantOrEpoch(iso: String): Instant =
    runCatching { Instant.parse(iso) }.getOrElse { Instant.EPOCH }

private fun groupReactions(items: List<ReactionDTO>): Map<String, List<ReactionDTO>> =
    items.groupBy { it.messageId }
