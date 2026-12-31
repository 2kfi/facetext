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
import com.facetext.android.data.model.SendMessageRequest
import com.facetext.android.data.thread.ThreadThemeId
import com.facetext.android.data.thread.ThreadThemeStore
import java.io.File
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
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
)

class ThreadViewModel(
    private val api: FaceTextApi,
    private val mediaClient: MediaClient,
    private val themeStore: ThreadThemeStore,
    private val meta: ThreadMeta,
    private val myUserId: String,
) : ViewModel() {
    private val _state = MutableStateFlow(
        ThreadUiState(
            myUserId = myUserId,
            theme = themeStore.get(meta.conversationId),
        )
    )
    val state: StateFlow<ThreadUiState> = _state.asStateFlow()

    init {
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

    fun onDraftChange(value: String) = _state.update { it.copy(draft = value, sendError = null) }

    fun setReplyTo(message: MessageDTO?) = _state.update { it.copy(replyTo = message) }

    fun clearReply() = _state.update { it.copy(replyTo = null) }

    fun setTheme(theme: ThreadThemeId) {
        themeStore.set(meta.conversationId, theme)
        _state.update { it.copy(theme = theme) }
    }

    fun send() {
        val s = _state.value
        val body = s.draft.trim()
        if (body.isEmpty() || s.sending) return
        val clientMessageId = UUID.randomUUID().toString()
        val replyToId = s.replyTo?.id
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
                // mark read after own send so thread stays read.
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
        val clientMessageId = UUID.randomUUID().toString()
        val replyToId = s.replyTo?.id
        _state.update { it.copy(uploading = true, uploadError = null, sendError = null) }
        viewModelScope.launch {
            try {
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
                val created = api.sendMessage(
                    SendMessageRequest(
                        conversationId = meta.conversationId,
                        clientMessageId = clientMessageId,
                        body = null,
                        mediaId = completed.media.id,
                        replyToMessageId = replyToId,
                    )
                )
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
                // No automatic retry: keeps upload/complete/send idempotency boundaries explicit.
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

    companion object {
        private const val PAGE_SIZE = 30

        fun factory(
            api: FaceTextApi,
            mediaClient: MediaClient,
            themeStore: ThreadThemeStore,
            meta: ThreadMeta,
            myUserId: String,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T =
                ThreadViewModel(api, mediaClient, themeStore, meta, myUserId) as T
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
