@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package com.facetext.android.ui.inbox

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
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
import androidx.compose.ui.graphics.graphicsLayer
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
import com.facetext.android.ui.common.motionTween
import com.facetext.android.ui.common.pressScaleEffect
import com.facetext.android.ui.common.rememberPressScale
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

    // Directional slide: opening a thread moves forward (in from right), back moves left.
    AnimatedContent(
        targetState = selected?.conversation?.id,
        transitionSpec = {
            if (targetState != null) {
                (slideInHorizontally(animationSpec = motionTween()) { it } + fadeIn(motionTween(180))) togetherWith
                    (slideOutHorizontally(animationSpec = motionTween()) { -it / 4 } + fadeOut(motionTween(120)))
            } else {
                (slideInHorizontally(animationSpec = motionTween()) { -it / 4 } + fadeIn(motionTween(180))) togetherWith
                    (slideOutHorizontally(animationSpec = motionTween()) { it } + fadeOut(motionTween(120)))
            }
        },
        label = "inbox-thread-nav",
    ) { selectedId ->
        val current = selectedId?.let { id -> state.rows.firstOrNull { it.conversation.id == id } }
        if (current != null) {
            val meta = remember(current.conversation.id, current.conversation.kind, current.otherUser?.avatarUrl, current.otherMember?.nicknameOverride, current.otherUser?.username, current.conversation.title, current.otherUser?.id) {
                ThreadMeta(
                    conversationId = current.conversation.id,
                    kind = current.conversation.kind,
                    label = rowLabel(current),
                    avatarUrl = current.otherUser?.avatarUrl,
                    peerUserId = current.otherUser?.id,
                )
            }
            val threadVm: ThreadViewModel = viewModel(
                key = "thread-${current.conversation.id}-$myUserId",
                factory = ThreadViewModel.factory(api, mediaClient, themeStore, meta, myUserId, tokenStore),
            )
            ThreadScreen(
                viewModel = threadVm,
                meta = meta,
                onBack = { viewModel.selectConversation(null) },
            )
        } else {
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
                            .padding(horizontal = 16.dp, vertical = 16.dp),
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
                            Spacer(Modifier.width(8.dp))
                            Text("⌄", color = cs.onSurfaceVariant, style = MaterialTheme.typography.titleMedium)
                        }
                        IconCircleButton(label = "↻", contentDesc = "Refresh conversations", onClick = viewModel::refresh)
                        Spacer(Modifier.width(8.dp))
                        IconCircleButton(label = "✎", contentDesc = "New message", onClick = { showSearch = !showSearch })
                        Spacer(Modifier.width(8.dp))
                        IconCircleButton(label = "⚙", contentDesc = "Settings", onClick = onOpenSettings)
                    }
                    HorizontalDivider(color = cs.outlineVariant)

                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(bottom = 24.dp),
                    ) {
                        item(key = "search") {
                            // Search
                            Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp)) {
                                OutlinedTextField(
                                    value = state.searchQuery,
                                    onValueChange = {
                                        viewModel.onSearchQueryChange(it)
                                        if (it.isNotEmpty()) showSearch = true
                                    },
                                    modifier = Modifier.fillMaxWidth(),
                                    placeholder = { Text("Search username or chat", color = cs.onSurfaceVariant) },
                                    leadingIcon = { Text("⌕", color = cs.onSurfaceVariant, style = MaterialTheme.typography.titleMedium) },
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
                        item(key = "notes") {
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
                        item(key = "filters") {
                            FilterTabs(
                                selected = filter,
                                onSelect = { filter = it },
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            )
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
                        Column(modifier = Modifier.animateItem()) {
                            ConversationRow(
                                row = row,
                                onClick = { viewModel.selectConversation(row.conversation.id) },
                            )
                            HorizontalDivider(color = cs.outlineVariant, modifier = Modifier.padding(start = 88.dp))
                        }
                    }
                }
            }
        }
    }
        }
    }
}

@Composable
private fun IconCircleButton(label: String, contentDesc: String, onClick: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    val (interaction, scale) = rememberPressScale(pressedScale = 0.92f)
    Box(
        modifier = Modifier
            .size(40.dp)
            .pressScaleEffect(scale)
            .clip(CircleShape)
            .background(cs.surfaceContainerLow)
            .clickable(interactionSource = interaction, indication = null, onClick = onClick)
            .semantics { contentDescription = contentDesc },
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = cs.onSurface, style = MaterialTheme.typography.titleMedium)
    }
}

@Composable
private fun FilterTabs(
    selected: InboxFilter,
    onSelect: (InboxFilter) -> Unit,
    modifier: Modifier = Modifier,
) {
    val cs = MaterialTheme.colorScheme
    val tabs = listOf(InboxFilter.Primary to "Primary", InboxFilter.Groups to "Groups", InboxFilter.Requests to "Requests")
    val selectedIndex = tabs.indexOfFirst { it.first == selected }.coerceAtLeast(0)

    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(999.dp))
            .background(cs.surfaceContainer)
            .padding(4.dp),
    ) {
        val tabWidth = (maxWidth - 0.dp) / tabs.size
        val indicatorOffset by animateDpAsState(
            targetValue = tabWidth * selectedIndex,
            animationSpec = motionTween(),
            label = "filterIndicator",
        )
        // Sliding indicator (single element) — animates position across tabs.
        Box(
            Modifier
                .offset(x = indicatorOffset)
                .width(tabWidth)
                .height(40.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(cs.onSurface),
        )
        Row(Modifier.fillMaxWidth()) {
            tabs.forEach { (value, label) ->
                val isSelected = value == selected
                val textColor by animateColorAsState(
                    targetValue = if (isSelected) cs.surfaceContainerLowest else cs.onSurfaceVariant,
                    animationSpec = motionTween(180),
                    label = "filterText",
                )
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .height(40.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = { onSelect(value) },
                        )
                        .semantics { contentDescription = "$label filter${if (isSelected) ", selected" else ""}" },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        label,
                        style = MaterialTheme.typography.labelLarge,
                        color = textColor,
                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                    )
                }
            }
        }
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
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(72.dp).animateItem()) {
                NoteBubble(text = myNoteText ?: "Note...", muted = myNoteText == null)
                Spacer(Modifier.height(8.dp))
                Box {
                    AvatarBubble(label = myUsername, avatarUrl = null, size = 56)
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .size(24.dp)
                            .clip(CircleShape)
                            .background(cs.primary)
                            .border(2.dp, cs.surfaceContainerLowest, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) { Text("+", color = cs.onPrimary, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold) }
                }
                Spacer(Modifier.height(8.dp))
                Text("Your note", style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant, maxLines = 1)
            }
        }
        items(counterpartNotes, key = { "note-${it.note.userId}" }) { item ->
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(72.dp).animateItem()) {
                NoteBubble(text = item.note.text, muted = false)
                Spacer(Modifier.height(8.dp))
                AvatarBubble(label = item.label, avatarUrl = item.user?.avatarUrl, size = 56)
                Spacer(Modifier.height(8.dp))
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
    val (interaction, scale) = rememberPressScale(pressedScale = 0.985f)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .pressScaleEffect(scale)
            .clickable(interactionSource = interaction, indication = null, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 16.dp)
            .semantics { contentDescription = if (unread) "$label, unread conversation" else "$label conversation" },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AvatarBubble(label = label, avatarUrl = row.otherUser?.avatarUrl, size = 48)
        Spacer(Modifier.width(16.dp))
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    label,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = if (unread) FontWeight.SemiBold else FontWeight.Medium,
                    color = cs.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (time.isNotEmpty()) {
                    Spacer(Modifier.width(8.dp))
                    Text(time, style = MaterialTheme.typography.labelSmall, color = if (unread) cs.primary else cs.onSurfaceVariant)
                }
            }
            Spacer(Modifier.height(4.dp))
            Text(
                when {
                    row.conversation.kind == ConversationKind.GROUP -> "Group conversation"
                    unread -> "New activity"
                    row.conversation.lastMessageAt != null -> "Opened"
                    else -> "No messages yet"
                },
                style = MaterialTheme.typography.bodySmall,
                color = if (unread) cs.onSurface else cs.onSurfaceVariant,
                fontWeight = if (unread) FontWeight.Medium else FontWeight.Normal,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (unread) {
            Spacer(Modifier.width(16.dp))
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(cs.primary)
                    .semantics { contentDescription = "Unread indicator" },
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
