package com.facetext.android.ui.inbox

import androidx.compose.foundation.background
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
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.facetext.android.data.model.ConversationKind
import com.facetext.android.data.model.UserDTO

@Composable
fun InboxScreen(
    viewModel: InboxViewModel,
    onLogout: () -> Unit,
) {
    val state by viewModel.state.collectAsState()
    val selected = state.rows.firstOrNull { it.conversation.id == state.selectedConversationId }

    if (selected != null) {
        ConversationPlaceholder(
            label = rowLabel(selected),
            kind = if (selected.conversation.kind == ConversationKind.GROUP) "Group" else "Direct message",
            onBack = { viewModel.selectConversation(null) },
        )
        return
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 16.dp),
    ) {
        item {
            Spacer(Modifier.height(8.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Messages", style = MaterialTheme.typography.headlineMedium)
                    val who = state.me?.username
                    if (!who.isNullOrBlank()) {
                        Text(
                            "@$who",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Row {
                    TextButton(onClick = viewModel::refresh) { Text("Refresh") }
                    TextButton(onClick = onLogout) { Text("Log out") }
                }
            }
            Spacer(Modifier.height(16.dp))
        }

        item {
            Text("Notes", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(8.dp))
            NotesRow(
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
            Spacer(Modifier.height(20.dp))
        }

        item {
            Text("New message", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(8.dp))
            NewConversationSection(
                query = state.searchQuery,
                results = state.searchResults,
                searchBusy = state.searchBusy,
                creating = state.creatingDm,
                error = state.searchError,
                groupMode = state.groupMode,
                groupTitle = state.groupTitle,
                groupSelected = state.groupSelected,
                onQueryChange = viewModel::onSearchQueryChange,
                onPickUser = { user ->
                    if (state.groupMode) viewModel.toggleGroupUser(user) else viewModel.startDmWith(user)
                },
                onToggleGroupMode = viewModel::toggleGroupMode,
                onGroupTitleChange = viewModel::onGroupTitleChange,
                onToggleGroupUser = viewModel::toggleGroupUser,
                onCreateGroup = viewModel::createGroup,
            )
            Spacer(Modifier.height(20.dp))
        }

        item {
            Text("Inbox", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(8.dp))
        }

        when {
            state.loading -> item { Text("Loading conversations...") }
            state.error != null -> item {
                Text(state.error ?: "Error", color = MaterialTheme.colorScheme.error)
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = viewModel::refresh) { Text("Try again") }
            }
            state.rows.isEmpty() -> item {
                Text(
                    "No conversations yet. Search for a username to start a message.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            else -> items(state.rows, key = { it.conversation.id }) { row ->
                ConversationRow(
                    row = row,
                    onClick = { viewModel.selectConversation(row.conversation.id) },
                )
                HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant)
            }
        }

        item { Spacer(Modifier.height(24.dp)) }
    }
}

@Composable
private fun NotesRow(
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
    LazyRow(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        contentPadding = PaddingValues(vertical = 4.dp),
    ) {
        item(key = "my-note") {
            NoteComposerCard(
                username = myUsername,
                noteText = myNoteText,
                noteExpiry = myNoteExpiry,
                draft = noteDraft,
                busy = noteBusy,
                error = noteError,
                onDraftChange = onDraftChange,
                onSave = onSave,
                onDelete = onDelete,
            )
        }
        items(counterpartNotes, key = { "note-${it.note.userId}" }) { item ->
            ReadOnlyNoteCard(item)
        }
    }
}

@Composable
private fun NoteComposerCard(
    username: String,
    noteText: String?,
    noteExpiry: String?,
    draft: String,
    busy: Boolean,
    error: String?,
    onDraftChange: (String) -> Unit,
    onSave: () -> Unit,
    onDelete: () -> Unit,
) {
    Card(
        modifier = Modifier.width(220.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                AvatarBubble(label = username, avatarUrl = null, size = 36)
                Spacer(Modifier.width(8.dp))
                Column {
                    Text("Your note", style = MaterialTheme.typography.labelLarge)
                    Text("@$username", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Spacer(Modifier.height(8.dp))
            if (noteText != null) {
                Text(noteText, style = MaterialTheme.typography.bodyMedium)
                if (noteExpiry != null) {
                    Text(
                        formatExpiry(noteExpiry),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Spacer(Modifier.height(8.dp))
                OutlinedButton(
                    onClick = onDelete,
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth(),
                ) { Text(if (busy) "Working..." else "Delete note") }
            } else {
                OutlinedTextField(
                    value = draft,
                    onValueChange = onDraftChange,
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Share a note") },
                    minLines = 2,
                    maxLines = 3,
                )
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = onSave,
                    enabled = !busy && draft.trim().isNotEmpty(),
                    modifier = Modifier.fillMaxWidth(),
                ) { Text(if (busy) "Saving..." else "Save note") }
            }
            if (error != null) {
                Spacer(Modifier.height(6.dp))
                Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
private fun ReadOnlyNoteCard(item: NoteCardUi) {
    Card(
        modifier = Modifier.width(180.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                AvatarBubble(label = item.label, avatarUrl = item.user?.avatarUrl, size = 36)
                Spacer(Modifier.width(8.dp))
                Text(
                    item.label,
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.height(8.dp))
            Text(item.note.text, style = MaterialTheme.typography.bodyMedium, maxLines = 4, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(4.dp))
            Text(
                formatExpiry(item.note.expiresAt),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun NewConversationSection(
    query: String,
    results: List<UserDTO>,
    searchBusy: Boolean,
    creating: Boolean,
    error: String?,
    groupMode: Boolean,
    groupTitle: String,
    groupSelected: List<UserDTO>,
    onQueryChange: (String) -> Unit,
    onPickUser: (UserDTO) -> Unit,
    onToggleGroupMode: () -> Unit,
    onGroupTitleChange: (String) -> Unit,
    onToggleGroupUser: (UserDTO) -> Unit,
    onCreateGroup: () -> Unit,
) {
    Column {
        OutlinedTextField(
            value = query,
            onValueChange = onQueryChange,
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Search by username") },
            singleLine = true,
        )
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = onToggleGroupMode) {
                Text(if (groupMode) "Cancel group" else "New group")
            }
            if (groupMode) {
                Text(
                    "${groupSelected.size} selected",
                    modifier = Modifier.align(Alignment.CenterVertically),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        if (groupMode) {
            OutlinedTextField(
                value = groupTitle,
                onValueChange = onGroupTitleChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Group title") },
                singleLine = true,
            )
            if (groupSelected.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                Text(
                    "Selected: " + groupSelected.joinToString { it.username },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Spacer(Modifier.height(8.dp))
            Button(
                onClick = onCreateGroup,
                enabled = !creating && groupTitle.trim().isNotEmpty() && groupSelected.isNotEmpty(),
            ) { Text(if (creating) "Creating..." else "Create group") }
            Spacer(Modifier.height(8.dp))
        }
        if (searchBusy) {
            Text("Searching...", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (error != null) {
            Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
        results.forEach { user ->
            val selected = groupSelected.any { it.id == user.id }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(enabled = !creating) { onPickUser(user) }
                    .padding(vertical = 10.dp)
                    .semantics { contentDescription = if (groupMode) "Select ${user.username}" else "Start chat with ${user.username}" },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AvatarBubble(label = user.username, avatarUrl = user.avatarUrl, size = 40)
                Spacer(Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(user.username, style = MaterialTheme.typography.bodyLarge)
                    Text(
                        if (groupMode) (if (selected) "Selected" else "Tap to add to group")
                        else "Tap to start a direct message",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (groupMode && selected) {
                    Text("Added", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant)
        }
    }
}

@Composable
private fun ConversationRow(row: InboxRowUi, onClick: () -> Unit) {
    val label = rowLabel(row)
    val unread = isUnread(row)
    val time = formatTimeShort(row.conversation.lastMessageAt)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 12.dp)
            .semantics { contentDescription = if (unread) "$label, unread" else label },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AvatarBubble(label = label, avatarUrl = row.otherUser?.avatarUrl, size = 48)
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    label,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Normal,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (time.isNotEmpty()) {
                    Spacer(Modifier.width(8.dp))
                    Text(
                        time,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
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
                color = if (unread) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (unread) {
            Spacer(Modifier.width(12.dp))
            Box(
                modifier = Modifier
                    .size(10.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primary)
                    .semantics { contentDescription = "Unread" },
            )
        }
    }
}

@Composable
private fun AvatarBubble(label: String, avatarUrl: String?, size: Int) {
    // avatarUrl is rendered as initials when image loading is not available (no Coil dep added).
    // This keeps the UI honest and functional; image loading can be added with media stack.
    Box(
        modifier = Modifier
            .size(size.dp)
            .clip(CircleShape)
            .background(MaterialTheme.colorScheme.primaryContainer),
        contentAlignment = Alignment.Center,
    ) {
        // avatarUrl intentionally not fetched here (no image dep). Initials are the safe fallback.
        val _ = avatarUrl
        Text(
            text = rowInitials(label),
            style = if (size >= 48) MaterialTheme.typography.titleMedium else MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onPrimaryContainer,
        )
    }
}

@Composable
private fun ConversationPlaceholder(
    label: String,
    kind: String,
    onBack: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 16.dp),
    ) {
        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack) { Text("Back") }
            Spacer(Modifier.width(8.dp))
            Column {
                Text(label, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(kind, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        HorizontalDivider(modifier = Modifier.padding(top = 8.dp))
        Spacer(Modifier.height(24.dp))
        Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
            Column(modifier = Modifier.padding(16.dp)) {
                Text("Thread comes next", style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(8.dp))
                Text(
                    "This conversation is selected. Message thread and composer are Ticket 18.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
