package com.facetext.android.ui.inbox

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.facetext.android.data.api.FaceTextApi
import com.facetext.android.data.api.MediaClient
import com.facetext.android.data.model.ConversationKind
import com.facetext.android.data.model.UserDTO
import com.facetext.android.data.thread.ThreadThemeStore
import com.facetext.android.ui.thread.ThreadMeta
import com.facetext.android.ui.thread.ThreadScreen
import com.facetext.android.ui.thread.ThreadViewModel

private enum class InboxFilter { Primary, Groups, Requests }

@Composable
fun InboxScreen(
    viewModel: InboxViewModel,
    api: FaceTextApi,
    mediaClient: MediaClient,
    themeStore: ThreadThemeStore,
    tokenStore: com.facetext.android.data.auth.TokenStore,
    myUserId: String,
    onLogout: () -> Unit,
    onOpenSettings: () -> Unit = {},
) {
    val state by viewModel.state.collectAsState()
    val selected = state.rows.firstOrNull { it.conversation.id == state.selectedConversationId }
    var filter by remember { mutableStateOf(InboxFilter.Primary) }
    var showSearch by remember { mutableStateOf(false) }
    val cs = MaterialTheme.colorScheme

    if (selected != null) {
        val meta = remember(selected.conversation.id, selected.conversation.kind, selected.otherUser?.avatarUrl, selected.otherMember?.nicknameOverride, selected.otherUser?.username, selected.conversation.title, selected.otherUser?.id) {
            ThreadMeta(
                conversationId = selected.conversation.id,
                kind = selected.conversation.kind,
                label = rowLabel(selected),
                avatarUrl = selected.otherUser?.avatarUrl,
                peerUserId = selected.otherUser?.id,
            )
        }
        val threadVm: ThreadViewModel = viewModel(
            key = "thread-${selected.conversation.id}-$myUserId",
            factory = ThreadViewModel.factory(api, mediaClient, themeStore, meta, myUserId, tokenStore),
        )
        ThreadScreen(
            viewModel = threadVm,
            meta = meta,
            onBack = { viewModel.selectConversation(null) },
        )
        return
    }

    val filteredRows = when (filter) {
        InboxFilter.Primary -> state.rows.filter { it.conversation.kind == ConversationKind.DM }
        InboxFilter.Groups -> state.rows.filter { it.conversation.kind == ConversationKind.GROUP }
        InboxFilter.Requests -> emptyList()
    }

    Surface(modifier = Modifier.fillMaxSize(), color = cs.surfaceContainerLowest) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier.weight(1f).clickable(onClick = onOpenSettings),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = state.me?.username ?: "Messages",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                        color = cs.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.width(4.dp))
                    Text("⌄", color = cs.onSurface, fontSize = 18.sp)
                }
                IconCircleButton(label = "↻", contentDesc = "Refresh", onClick = viewModel::refresh)
                Spacer(Modifier.width(4.dp))
                IconCircleButton(label = "✎", contentDesc = "New message", onClick = { showSearch = !showSearch })
                Spacer(Modifier.width(4.dp))
                IconCircleButton(label = "⚙", contentDesc = "Settings", onClick = onOpenSettings)
            }
            HorizontalDivider(color = cs.outlineVariant)

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(bottom = 24.dp),
            ) {
                item {
                    // Search
                    Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                        OutlinedTextField(
                            value = state.searchQuery,
                            onValueChange = {
                                viewModel.onSearchQueryChange(it)
                                if (it.isNotEmpty()) showSearch = true
                            },
                            modifier = Modifier.fillMaxWidth(),
                            placeholder = { Text("Search username or chat", color = cs.onSurfaceVariant) },
                            leadingIcon = { Text("⌕", color = cs.onSurfaceVariant, fontSize = 18.sp) },
                            singleLine = true,
                            shape = RoundedCornerShape(999.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = cs.primary,
                                unfocusedBorderColor = Color.Transparent,
                                focusedContainerColor = cs.surfaceContainer,
                                unfocusedContainerColor = cs.surfaceContainer,
                            ),
                        )
                    }
                }

                // Notes row
                item {
                    NotesStrip(
                        myUsername = state.me?.username ?: "You",
                        myNoteText = state.myNote?.text,
                        myNoteExpiry = state.myNote?.expiresAt,
                        noteDraft = state.noteDraft,
                        noteBusy = state.noteBusy,
                        noteError = state.noteError,
                        counterpartNotes = state.counterpartNotes,
                        onDraftChange = viewModel::onNoteDraftChange,
                        onSave = viewModel::saveNote,
                        onDelete = viewModel::deleteMyNote,
                    )
                    Spacer(Modifier.height(8.dp))
                }

                // Filter tabs
                item {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        FilterPill("Primary", selected = filter == InboxFilter.Primary) { filter = InboxFilter.Primary }
                        FilterPill("Groups", selected = filter == InboxFilter.Groups) { filter = InboxFilter.Groups }
                        FilterPill("Requests", selected = filter == InboxFilter.Requests) { filter = InboxFilter.Requests }
                    }
                    Spacer(Modifier.height(8.dp))
                }

                // New message / search results / group creation
                if (showSearch || state.searchQuery.isNotBlank() || state.groupMode || state.searchResults.isNotEmpty() || state.searchError != null) {
                    item {
                        Column(modifier = Modifier.padding(horizontal = 16.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text("New message", style = MaterialTheme.typography.titleSmall, color = cs.onSurface, modifier = Modifier.weight(1f))
                                TextButton(onClick = viewModel::toggleGroupMode) {
                                    Text(if (state.groupMode) "Cancel group" else "New group")
                                }
                            }
                            if (state.groupMode) {
                                OutlinedTextField(
                                    value = state.groupTitle,
                                    onValueChange = viewModel::onGroupTitleChange,
                                    modifier = Modifier.fillMaxWidth(),
                                    placeholder = { Text("Group title") },
                                    singleLine = true,
                                    shape = RoundedCornerShape(12.dp),
                                )
                                if (state.groupSelected.isNotEmpty()) {
                                    Spacer(Modifier.height(6.dp))
                                    Text(
                                        "Selected: " + state.groupSelected.joinToString { it.username },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = cs.onSurfaceVariant,
                                    )
                                }
                                Spacer(Modifier.height(8.dp))
                                Button(
                                    onClick = viewModel::createGroup,
                                    enabled = !state.creatingDm && state.groupTitle.trim().isNotEmpty() && state.groupSelected.isNotEmpty(),
                                    shape = RoundedCornerShape(999.dp),
                                ) { Text(if (state.creatingDm) "Creating..." else "Create group") }
                                Spacer(Modifier.height(8.dp))
                            }
                            if (state.searchBusy) {
                                Text("Searching...", style = MaterialTheme.typography.bodySmall, color = cs.onSurfaceVariant)
                            }
                            if (state.searchError != null) {
                                Text(state.searchError ?: "", color = cs.error, style = MaterialTheme.typography.bodySmall)
                            }
                            state.searchResults.forEach { user ->
                                val selectedUser = state.groupSelected.any { it.id == user.id }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(enabled = !state.creatingDm) { if (state.groupMode) viewModel.toggleGroupUser(user) else viewModel.startDmWith(user) }
                                        .padding(vertical = 10.dp)
                                        .semantics { contentDescription = if (state.groupMode) "Select ${user.username}" else "Start chat with ${user.username}" },
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    AvatarBubble(label = user.username, avatarUrl = user.avatarUrl, size = 40)
                                    Spacer(Modifier.width(12.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(user.username, style = MaterialTheme.typography.bodyLarge, color = cs.onSurface)
                                        Text(
                                            if (state.groupMode) (if (selectedUser) "Selected" else "Tap to add to group")
                                            else "Tap to start a direct message",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = cs.onSurfaceVariant,
                                        )
                                    }
                                    if (state.groupMode && selectedUser) {
                                        Text("Added", color = cs.primary, style = MaterialTheme.typography.labelMedium)
                                    }
                                }
                                HorizontalDivider(color = cs.outlineVariant)
                            }
                            Spacer(Modifier.height(8.dp))
                        }
                    }
                }

                // Inbox rows
                when {
                    state.loading -> item { Text("Loading conversations...", modifier = Modifier.padding(16.dp), color = cs.onSurfaceVariant) }
                    state.error != null -> item {
                        Column(modifier = Modifier.padding(16.dp)) {
                            Text(state.error ?: "Error", color = cs.error)
                            Spacer(Modifier.height(8.dp))
                            OutlinedButton(onClick = viewModel::refresh) { Text("Try again") }
                        }
                    }
                    filteredRows.isEmpty() -> item {
                        Text(
                            when (filter) {
                                InboxFilter.Requests -> "No requests."
                                InboxFilter.Groups -> "No group conversations yet."
                                InboxFilter.Primary -> "No conversations yet. Search for a username to start a message."
                            },
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                            color = cs.onSurfaceVariant,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    else -> items(filteredRows, key = { it.conversation.id }) { row ->
                        ConversationRow(
                            row = row,
                            onClick = { viewModel.selectConversation(row.conversation.id) },
                        )
                        HorizontalDivider(color = cs.outlineVariant, modifier = Modifier.padding(start = 76.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun IconCircleButton(label: String, contentDesc: String, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .clickable(onClick = onClick)
            .semantics { contentDescription = contentDesc },
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = cs.onSurface, fontSize = 18.sp)
    }
}

@Composable
private fun FilterPill(label: String, selected: Boolean, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) cs.onSurface else cs.surfaceContainer)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelLarge,
            color = if (selected) cs.surfaceContainerLowest else cs.onSurfaceVariant,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun NotesStrip(
    myUsername: String,
    myNoteText: String?,
    myNoteExpiry: String?,
    noteDraft: String,
    noteBusy: Boolean,
    noteError: String?,
    counterpartNotes: List<NoteCardUi>,
    onDraftChange: (String) -> Unit,
    onSave: () -> Unit,
    onDelete: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    LazyRow(
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        item(key = "my-note") {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(76.dp)) {
                NoteBubble(text = myNoteText ?: "Note...", muted = myNoteText == null)
                Spacer(Modifier.height(6.dp))
                Box {
                    AvatarBubble(label = myUsername, avatarUrl = null, size = 56)
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .size(20.dp)
                            .clip(CircleShape)
                            .background(cs.primary)
                            .border(2.dp, cs.surfaceContainerLowest, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) { Text("+", color = cs.onPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold) }
                }
                Spacer(Modifier.height(4.dp))
                Text("Your note", style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant, maxLines = 1)
            }
        }
        items(counterpartNotes, key = { "note-${it.note.userId}" }) { item ->
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(76.dp)) {
                NoteBubble(text = item.note.text, muted = false)
                Spacer(Modifier.height(6.dp))
                AvatarBubble(label = item.label, avatarUrl = item.user?.avatarUrl, size = 56)
                Spacer(Modifier.height(4.dp))
                Text(item.label, style = MaterialTheme.typography.labelSmall, color = cs.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }

    // Inline note composer (keeps existing functionality) - compact.
    Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
        if (myNoteText != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Your note: ", style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant)
                Text(formatExpiry(myNoteExpiry ?: ""), style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant)
                Spacer(Modifier.weight(1f))
                TextButton(onClick = onDelete, enabled = !noteBusy) { Text(if (noteBusy) "Working..." else "Delete note") }
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = noteDraft,
                    onValueChange = onDraftChange,
                    modifier = Modifier.weight(1f),
                    placeholder = { Text("Share a note") },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                )
                Spacer(Modifier.width(8.dp))
                Button(
                    onClick = onSave,
                    enabled = !noteBusy && noteDraft.trim().isNotEmpty(),
                    shape = RoundedCornerShape(999.dp),
                ) { Text(if (noteBusy) "..." else "Save") }
            }
        }
        if (noteError != null) {
            Text(noteError, color = cs.error, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun NoteBubble(text: String, muted: Boolean) {
    val cs = MaterialTheme.colorScheme
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(12.dp))
            .background(if (muted) cs.surfaceContainer else cs.surfaceContainerLow)
            .border(1.dp, cs.outlineVariant, RoundedCornerShape(12.dp))
            .padding(horizontal = 8.dp, vertical = 6.dp),
    ) {
        Text(
            text,
            style = MaterialTheme.typography.labelSmall,
            color = if (muted) cs.onSurfaceVariant else cs.onSurface,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
            lineHeight = 14.sp,
        )
    }
}

@Composable
private fun ConversationRow(row: InboxRowUi, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val label = rowLabel(row)
    val unread = isUnread(row)
    val time = formatTimeShort(row.conversation.lastMessageAt)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp)
            .semantics { contentDescription = if (unread) "$label, unread" else label },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AvatarBubble(label = label, avatarUrl = row.otherUser?.avatarUrl, size = 52)
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    label,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Medium,
                    color = cs.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (time.isNotEmpty()) {
                    Spacer(Modifier.width(8.dp))
                    Text(time, style = MaterialTheme.typography.bodySmall, color = if (unread) cs.primary else cs.onSurfaceVariant)
                }
            }
            Spacer(Modifier.height(2.dp))
            Text(
                when {
                    row.conversation.kind == ConversationKind.GROUP -> "Group conversation"
                    unread -> "New activity"
                    row.conversation.lastMessageAt != null -> "Opened"
                    else -> "No messages yet"
                },
                style = MaterialTheme.typography.bodyMedium,
                color = if (unread) cs.onSurface else cs.onSurfaceVariant,
                fontWeight = if (unread) FontWeight.Medium else FontWeight.Normal,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (unread) {
            Spacer(Modifier.width(12.dp))
            Box(
                modifier = Modifier
                    .size(9.dp)
                    .clip(CircleShape)
                    .background(cs.primary)
                    .semantics { contentDescription = "Unread" },
            )
        }
    }
}

@Composable
private fun AvatarBubble(label: String, avatarUrl: String?, size: Int) {
    // avatarUrl not fetched (no image dep in this module scope); initials are the safe fallback.
    val cs = MaterialTheme.colorScheme
    val unusedAvatarUrl = avatarUrl
    Box(
        modifier = Modifier
            .size(size.dp)
            .clip(CircleShape)
            .background(cs.primaryContainer),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = rowInitials(label),
            style = if (size >= 48) MaterialTheme.typography.titleMedium else MaterialTheme.typography.labelLarge,
            color = cs.onPrimaryContainer,
            fontWeight = FontWeight.SemiBold,
        )
    }
}
