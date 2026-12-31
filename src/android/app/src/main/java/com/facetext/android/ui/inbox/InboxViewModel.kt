package com.facetext.android.ui.inbox

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.facetext.android.data.api.FaceTextApi
import com.facetext.android.data.auth.TokenStore
import com.facetext.android.data.model.ConversationDTO
import com.facetext.android.data.model.CreateDmRequest
import com.facetext.android.data.model.CreateGroupRequest
import com.facetext.android.data.model.CreateNoteRequest
import com.facetext.android.data.model.MemberDTO
import com.facetext.android.data.model.NoteDTO
import com.facetext.android.data.model.UserDTO
import java.time.Instant
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope

data class InboxRowUi(
    val conversation: ConversationDTO,
    val myMember: MemberDTO? = null,
    val otherUser: UserDTO? = null,
    val otherMember: MemberDTO? = null,
)

data class NoteCardUi(
    val user: UserDTO?,
    val label: String,
    val note: NoteDTO,
    val isMine: Boolean,
)

data class InboxUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val me: UserDTO? = null,
    val rows: List<InboxRowUi> = emptyList(),
    val myNote: NoteDTO? = null,
    val noteDraft: String = "",
    val noteBusy: Boolean = false,
    val noteError: String? = null,
    val counterpartNotes: List<NoteCardUi> = emptyList(),
    val searchQuery: String = "",
    val searchResults: List<UserDTO> = emptyList(),
    val searchBusy: Boolean = false,
    val searchError: String? = null,
    val creatingDm: Boolean = false,
    val groupMode: Boolean = false,
    val groupTitle: String = "",
    val groupSelected: List<UserDTO> = emptyList(),
    val selectedConversationId: String? = null,
)

class InboxViewModel(
    private val api: FaceTextApi,
    private val tokenStore: TokenStore,
    private val myUserId: String,
) : ViewModel() {
    private val _state = MutableStateFlow(InboxUiState())
    val state: StateFlow<InboxUiState> = _state.asStateFlow()

    private val profileCache = mutableMapOf<String, UserDTO>()
    private var searchJob: Job? = null

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch {
            _state.update { it.copy(loading = true, error = null) }
            try {
                val me = runCatching { api.me().user }.getOrNull()
                val conversations = api.conversations().items
                    .sortedByDescending { it.lastMessageAt ?: it.updatedAt }
                val myNote = runCatching { api.myNote().note }.getOrNull()

                val toFetch = conversations.take(MEMBER_FETCH_LIMIT)
                val membersByConvo = supervisorScope {
                    toFetch.map { c ->
                        async { c.id to runCatching { api.conversationMembers(c.id).items }.getOrElse { emptyList() } }
                    }.awaitAll().toMap()
                }

                // Collect counterpart user IDs (DM others) bounded.
                val counterpartIds = LinkedHashSet<String>()
                for (c in toFetch) {
                    val members = membersByConvo[c.id].orEmpty()
                    if (c.kind.name == "DM" || c.kind == com.facetext.android.data.model.ConversationKind.DM) {
                        val other = members.firstOrNull { it.userId != myUserId }
                        if (other != null) counterpartIds.add(other.userId)
                    }
                }
                val idsToFetch = counterpartIds.filter { !profileCache.containsKey(it) }.take(PROFILE_FETCH_LIMIT)
                if (idsToFetch.isNotEmpty()) {
                    supervisorScope {
                        idsToFetch.map { id ->
                            async {
                                runCatching { api.user(id).user }.onSuccess { profileCache[id] = it }
                            }
                        }.awaitAll()
                    }
                }

                val rows = conversations.map { c ->
                    val members = membersByConvo[c.id].orEmpty()
                    val myMember = members.firstOrNull { it.userId == myUserId }
                    val otherMember = if (c.kind == com.facetext.android.data.model.ConversationKind.DM) {
                        members.firstOrNull { it.userId != myUserId }
                    } else null
                    val otherUser = otherMember?.userId?.let { profileCache[it] }
                    InboxRowUi(c, myMember = myMember, otherUser = otherUser, otherMember = otherMember)
                }

                val noteIds = counterpartIds.take(NOTE_USER_LIMIT).toList()
                val counterpartNotes = if (noteIds.isEmpty()) emptyList() else supervisorScope {
                    noteIds.map { id ->
                        async {
                            val note = runCatching { api.userNote(id).note }.getOrNull() ?: return@async null
                            val u = profileCache[id]
                            val label = u?.username ?: shortId(id)
                            NoteCardUi(user = u, label = label, note = note, isMine = false)
                        }
                    }.awaitAll().filterNotNull()
                }.filter { !isExpired(it.note.expiresAt) }

                _state.update {
                    it.copy(
                        loading = false,
                        error = null,
                        me = me ?: it.me,
                        rows = rows,
                        myNote = myNote?.takeUnless { n -> isExpired(n.expiresAt) },
                        counterpartNotes = counterpartNotes,
                    )
                }
            } catch (_: Exception) {
                _state.update { it.copy(loading = false, error = "Could not load inbox. Check connection and try again.") }
            }
        }
    }

    fun onNoteDraftChange(value: String) = _state.update { it.copy(noteDraft = value, noteError = null) }

    fun saveNote() {
        val text = _state.value.noteDraft.trim()
        if (text.isEmpty() || _state.value.noteBusy) {
            if (text.isEmpty()) _state.update { it.copy(noteError = "Write a note first.") }
            return
        }
        _state.update { it.copy(noteBusy = true, noteError = null) }
        viewModelScope.launch {
            try {
                val note = api.createNote(CreateNoteRequest(text = text)).note
                _state.update { it.copy(noteBusy = false, myNote = note, noteDraft = "") }
            } catch (_: Exception) {
                _state.update { it.copy(noteBusy = false, noteError = "Could not save note.") }
            }
        }
    }

    fun deleteMyNote() {
        val note = _state.value.myNote ?: return
        if (_state.value.noteBusy) return
        _state.update { it.copy(noteBusy = true, noteError = null) }
        viewModelScope.launch {
            try {
                val res = api.deleteNote(note.id)
                if (res.isSuccessful || res.code() == 404) {
                    _state.update { it.copy(noteBusy = false, myNote = null) }
                } else {
                    _state.update { it.copy(noteBusy = false, noteError = "Could not delete note.") }
                }
            } catch (_: Exception) {
                _state.update { it.copy(noteBusy = false, noteError = "Could not delete note.") }
            }
        }
    }

    fun onSearchQueryChange(value: String) {
        _state.update { it.copy(searchQuery = value, searchError = null) }
        searchJob?.cancel()
        val q = value.trim()
        if (q.isEmpty()) {
            _state.update { it.copy(searchResults = emptyList(), searchBusy = false) }
            return
        }
        searchJob = viewModelScope.launch {
            delay(SEARCH_DEBOUNCE_MS)
            _state.update { it.copy(searchBusy = true) }
            try {
                val items = api.searchUsers(q).items.filter { it.id != myUserId }
                _state.update { it.copy(searchResults = items, searchBusy = false) }
            } catch (_: Exception) {
                if (_state.value.searchQuery.trim() == q) {
                    _state.update { it.copy(searchResults = emptyList(), searchBusy = false, searchError = "Search failed.") }
                }
            }
        }
    }

    fun startDmWith(user: UserDTO) {
        if (_state.value.creatingDm) return
        profileCache[user.id] = user
        _state.update { it.copy(creatingDm = true, searchError = null) }
        viewModelScope.launch {
            try {
                val res = api.createDm(CreateDmRequest(participantUserId = user.id))
                _state.update { it.copy(creatingDm = false, searchQuery = "", searchResults = emptyList(), groupMode = false, groupSelected = emptyList(), groupTitle = "") }
                refresh()
                _state.update { it.copy(selectedConversationId = res.conversation.id) }
            } catch (_: Exception) {
                _state.update { it.copy(creatingDm = false, searchError = "Could not start conversation.") }
            }
        }
    }

    fun toggleGroupMode() = _state.update {
        it.copy(groupMode = !it.groupMode, groupSelected = emptyList(), groupTitle = "", searchError = null)
    }

    fun toggleGroupUser(user: UserDTO) = _state.update { s ->
        val exists = s.groupSelected.any { it.id == user.id }
        val next = if (exists) s.groupSelected.filterNot { it.id == user.id } else s.groupSelected + user
        s.copy(groupSelected = next, searchError = null)
    }

    fun onGroupTitleChange(value: String) = _state.update { it.copy(groupTitle = value, searchError = null) }

    fun createGroup() {
        val s = _state.value
        val title = s.groupTitle.trim()
        if (s.creatingDm) return
        if (title.isEmpty() || s.groupSelected.isEmpty()) {
            _state.update { it.copy(searchError = "Group needs a title and at least one person.") }
            return
        }
        _state.update { it.copy(creatingDm = true, searchError = null) }
        viewModelScope.launch {
            try {
                val res = api.createGroup(CreateGroupRequest(title = title, participantUserIds = s.groupSelected.map { it.id }))
                _state.update { it.copy(creatingDm = false, searchQuery = "", searchResults = emptyList(), groupMode = false, groupSelected = emptyList(), groupTitle = "") }
                refresh()
                _state.update { it.copy(selectedConversationId = res.conversation.id) }
            } catch (_: Exception) {
                _state.update { it.copy(creatingDm = false, searchError = "Could not create group.") }
            }
        }
    }

    fun selectConversation(id: String?) = _state.update { it.copy(selectedConversationId = id) }

    fun logout() {
        searchJob?.cancel()
        tokenStore.clear()
    }

    companion object {
        private const val MEMBER_FETCH_LIMIT = 20
        private const val NOTE_USER_LIMIT = 20
        private const val PROFILE_FETCH_LIMIT = 20
        private const val SEARCH_DEBOUNCE_MS = 300L

        fun factory(api: FaceTextApi, tokenStore: TokenStore, myUserId: String): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    InboxViewModel(api, tokenStore, myUserId) as T
            }
    }
}

fun rowLabel(row: InboxRowUi): String {
    if (row.conversation.kind == com.facetext.android.data.model.ConversationKind.GROUP) {
        return row.conversation.title?.trim()?.takeIf { it.isNotEmpty() } ?: "Group"
    }
    row.otherMember?.nicknameOverride?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
    row.otherUser?.username?.let { return it }
    return "Direct message"
}

fun rowInitials(label: String): String {
    val parts = label.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    val first = parts.getOrNull(0)?.firstOrNull()?.uppercaseChar()?.toString() ?: "?"
    val second = parts.getOrNull(1)?.firstOrNull()?.uppercaseChar()?.toString()
        ?: parts.getOrNull(0)?.drop(1)?.firstOrNull()?.uppercaseChar()?.toString() ?: ""
    return (first + second)
}

fun isUnread(row: InboxRowUi): Boolean {
    val last = row.conversation.lastMessageAt ?: return false
    val read = row.myMember?.lastReadAt ?: return true
    return parseInstant(last)?.let { l ->
        val r = parseInstant(read)
        r == null || l.isAfter(r)
    } ?: false
}

fun isExpired(expiresAt: String): Boolean {
    val exp = parseInstant(expiresAt) ?: return false
    return !exp.isAfter(Instant.now())
}

fun formatTimeShort(iso: String?): String {
    if (iso == null) return ""
    val inst = parseInstant(iso) ?: return ""
    val local = inst.atZone(java.time.ZoneId.systemDefault())
    val now = java.time.ZonedDateTime.now(local.zone)
    return if (local.toLocalDate() == now.toLocalDate()) {
        java.time.format.DateTimeFormatter.ofPattern("h:mm a").format(local)
    } else {
        java.time.format.DateTimeFormatter.ofPattern("MMM d").format(local)
    }
}

fun formatExpiry(iso: String): String {
    val inst = parseInstant(iso) ?: return ""
    val local = inst.atZone(java.time.ZoneId.systemDefault())
    val now = java.time.ZonedDateTime.now(local.zone)
    val sameDay = local.toLocalDate() == now.toLocalDate()
    val time = java.time.format.DateTimeFormatter.ofPattern("h:mm a").format(local)
    return if (sameDay) "until $time" else "until ${java.time.format.DateTimeFormatter.ofPattern("MMM d, h:mm a").format(local)}"
}

private fun parseInstant(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()

private fun shortId(id: String): String = id.take(8)
