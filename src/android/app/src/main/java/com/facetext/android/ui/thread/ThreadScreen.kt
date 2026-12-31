package com.facetext.android.ui.thread

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.facetext.android.data.model.ConversationKind
import com.facetext.android.data.model.MessageDTO
import com.facetext.android.data.thread.ThreadThemeId
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

@Composable
fun ThreadScreen(
    viewModel: ThreadViewModel,
    meta: ThreadMeta,
    onBack: () -> Unit,
) {
    val state by viewModel.state.collectAsState()
    val listState = rememberLazyListState()
    var lastCount by remember { mutableIntStateOf(-1) }

    // Scroll to bottom on first load and when a new message is appended.
    LaunchedEffect(state.loading, state.messages.size) {
        if (!state.loading && state.messages.isNotEmpty()) {
            val count = state.messages.size
            if (lastCount == -1 || count > lastCount) {
                listState.scrollToItem((count - 1 + if (state.hasMore) 1 else 0).coerceAtLeast(0))
            }
            lastCount = count
        }
    }

    val palette = threadPalette(state.theme)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.backdrop)
            .imePadding(),
    ) {
        ThreadHeader(
            meta = meta,
            theme = state.theme,
            onBack = onBack,
            onThemeChange = viewModel::setTheme,
        )
        HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant)

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            when {
                state.loading -> {
                    Text(
                        "Loading messages...",
                        modifier = Modifier.padding(16.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                state.error != null && state.messages.isEmpty() -> {
                    Column(modifier = Modifier.padding(16.dp)) {
                        Text(state.error ?: "Error", color = MaterialTheme.colorScheme.error)
                        Spacer(Modifier.height(8.dp))
                        TextButton(onClick = viewModel::refresh) { Text("Try again") }
                    }
                }
                else -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        state = listState,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (state.hasMore) {
                            item(key = "load-older") {
                                Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                    TextButton(
                                        onClick = viewModel::loadOlder,
                                        enabled = !state.loadingOlder,
                                    ) {
                                        Text(if (state.loadingOlder) "Loading..." else "Load older messages")
                                    }
                                }
                            }
                        }
                        if (state.messages.isEmpty()) {
                            item(key = "empty") {
                                Text(
                                    "No messages yet. Say hello.",
                                    modifier = Modifier.padding(vertical = 24.dp, horizontal = 8.dp),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                        items(state.messages, key = { it.id }) { message ->
                            val isMine = message.senderId == state.myUserId
                            val replyTo = message.replyToMessageId?.let { id -> state.messages.firstOrNull { it.id == id } }
                            MessageBubble(
                                message = message,
                                isMine = isMine,
                                replyPreview = replyPreview(replyTo, state.myUserId),
                                palette = palette,
                                onReply = { viewModel.setReplyTo(message) },
                            )
                        }
                    }
                }
            }
        }

        if (state.error != null && state.messages.isNotEmpty()) {
            Text(
                state.error ?: "",
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
            )
        }

        ComposerBar(
            draft = state.draft,
            sending = state.sending,
            sendError = state.sendError,
            replyTo = state.replyTo,
            myUserId = state.myUserId,
            palette = palette,
            onDraftChange = viewModel::onDraftChange,
            onSend = viewModel::send,
            onClearReply = viewModel::clearReply,
        )
    }
}

@Composable
private fun ThreadHeader(
    meta: ThreadMeta,
    theme: ThreadThemeId,
    onBack: () -> Unit,
    onThemeChange: (ThreadThemeId) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 8.dp, vertical = 8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack) { Text("Back") }
            Avatar(label = meta.label, avatarUrl = meta.avatarUrl, size = 40)
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    meta.label,
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    if (meta.kind == ConversationKind.GROUP) "Group" else "Direct message",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(Modifier.height(6.dp))
        Row(
            modifier = Modifier.padding(start = 8.dp, bottom = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "Theme",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            ThreadThemeId.entries.forEach { option ->
                ThemeDot(
                    option = option,
                    selected = option == theme,
                    onClick = { onThemeChange(option) },
                )
            }
        }
    }
}

@Composable
private fun ThemeDot(option: ThreadThemeId, selected: Boolean, onClick: () -> Unit) {
    val p = threadPalette(option)
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(if (selected) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent)
            .semantics { contentDescription = "${option.label} theme${if (selected) ", selected" else ""}" }
            .themeTap(onClick = onClick),
    ) {
        Box(
            modifier = Modifier
                .padding(horizontal = 8.dp, vertical = 6.dp)
                .size(20.dp)
                .clip(CircleShape)
                .background(p.ownBubble),
            contentAlignment = Alignment.Center,
        ) {
            if (selected) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(p.ownText),
                )
            }
        }
        Text(
            option.label,
            style = MaterialTheme.typography.labelSmall,
            color = if (selected) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(bottom = 4.dp, start = 4.dp, end = 4.dp),
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MessageBubble(
    message: MessageDTO,
    isMine: Boolean,
    replyPreview: String?,
    palette: ThreadPalette,
    onReply: () -> Unit,
) {
    val bubbleColor = if (isMine) palette.ownBubble else palette.otherBubble
    val textColor = if (isMine) palette.ownText else palette.otherText
    val shape = RoundedCornerShape(
        topStart = 18.dp,
        topEnd = 18.dp,
        bottomStart = if (isMine) 18.dp else 4.dp,
        bottomEnd = if (isMine) 4.dp else 18.dp,
    )

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = if (isMine) Alignment.End else Alignment.Start,
    ) {
        Surface(
            color = bubbleColor,
            shape = shape,
            modifier = Modifier
                .widthIn(max = 300.dp)
                .combinedClickable(
                    onClick = onReply,
                    onLongClick = onReply,
                )
                .semantics { contentDescription = if (isMine) "Your message. Tap to reply." else "Message. Tap to reply." },
        ) {
            Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                if (!replyPreview.isNullOrBlank()) {
                    Text(
                        replyPreview,
                        style = MaterialTheme.typography.labelSmall,
                        color = textColor.copy(alpha = 0.8f),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .padding(bottom = 6.dp)
                            .clip(RoundedCornerShape(6.dp))
                            .background(textColor.copy(alpha = 0.10f))
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
                Text(
                    text = message.body?.takeIf { it.isNotBlank() } ?: if (message.mediaId != null) "Media message" else "",
                    style = MaterialTheme.typography.bodyMedium,
                    color = textColor,
                )
            }
        }
        Spacer(Modifier.height(2.dp))
        Text(
            formatMessageTime(message.createdAt),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 4.dp),
        )
    }
}

@Composable
private fun ComposerBar(
    draft: String,
    sending: Boolean,
    sendError: String?,
    replyTo: MessageDTO?,
    myUserId: String,
    palette: ThreadPalette,
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    onClearReply: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        if (replyTo != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.otherBubble)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        if (replyTo.senderId == myUserId) "Replying to yourself" else "Replying",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = palette.otherText,
                    )
                    Text(
                        replyTo.body?.takeIf { it.isNotBlank() } ?: "Message",
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.otherText.copy(alpha = 0.85f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                TextButton(onClick = onClearReply) { Text("Cancel") }
            }
        }
        if (sendError != null) {
            Text(
                sendError,
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(bottom = 6.dp),
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Bottom,
        ) {
            OutlinedTextField(
                value = draft,
                onValueChange = onDraftChange,
                modifier = Modifier.weight(1f),
                placeholder = { Text("Message...") },
                minLines = 1,
                maxLines = 5,
            )
            Spacer(Modifier.width(8.dp))
            Button(
                onClick = onSend,
                enabled = draft.trim().isNotEmpty() && !sending,
            ) {
                Text(if (sending) "Sending" else "Send")
            }
        }
    }
}

@Composable
private fun Avatar(label: String, avatarUrl: String?, size: Int) {
    // avatarUrl not fetched (no image dep in Ticket 18 scope). Initials fallback is honest.
    val _ = avatarUrl
    Box(
        modifier = Modifier
            .size(size.dp)
            .clip(CircleShape)
            .background(MaterialTheme.colorScheme.primaryContainer),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            initials(label),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onPrimaryContainer,
        )
    }
}

private data class ThreadPalette(
    val backdrop: Color,
    val ownBubble: Color,
    val ownText: Color,
    val otherBubble: Color,
    val otherText: Color,
)

@Composable
private fun threadPalette(theme: ThreadThemeId): ThreadPalette {
    val scheme = MaterialTheme.colorScheme
    return when (theme) {
        ThreadThemeId.MINT -> ThreadPalette(
            backdrop = scheme.surface,
            ownBubble = scheme.primary,
            ownText = scheme.onPrimary,
            otherBubble = scheme.surfaceVariant,
            otherText = scheme.onSurface,
        )
        ThreadThemeId.OCEAN -> ThreadPalette(
            backdrop = scheme.surface,
            ownBubble = Color(0xFF1E6FA3),
            ownText = Color(0xFFFFFFFF),
            otherBubble = scheme.secondaryContainer,
            otherText = scheme.onSecondaryContainer,
        )
        ThreadThemeId.SUNSET -> ThreadPalette(
            backdrop = scheme.surface,
            ownBubble = Color(0xFFC45A2A),
            ownText = Color(0xFFFFFFFF),
            otherBubble = scheme.tertiaryContainer,
            otherText = scheme.onTertiaryContainer,
        )
        ThreadThemeId.GRAPHITE -> ThreadPalette(
            backdrop = scheme.surface,
            ownBubble = Color(0xFF3A3F45),
            ownText = Color(0xFFF5F5F5),
            otherBubble = scheme.surfaceVariant,
            otherText = scheme.onSurface,
        )
    }
}

private fun replyPreview(message: MessageDTO?, myUserId: String): String? {
    if (message == null) return null
    val who = if (message.senderId == myUserId) "You" else "Reply"
    val body = message.body?.takeIf { it.isNotBlank() } ?: "Message"
    return "$who: $body"
}

private fun initials(label: String): String {
    val parts = label.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    val first = parts.getOrNull(0)?.firstOrNull()?.uppercaseChar()?.toString() ?: "?"
    val second = parts.getOrNull(1)?.firstOrNull()?.uppercaseChar()?.toString()
        ?: parts.getOrNull(0)?.drop(1)?.firstOrNull()?.uppercaseChar()?.toString() ?: ""
    return first + second
}

private fun formatMessageTime(iso: String): String {
    val inst = runCatching { Instant.parse(iso) }.getOrNull() ?: return ""
    val local = inst.atZone(ZoneId.systemDefault())
    val now = ZonedDateTime.now(local.zone)
    return if (local.toLocalDate() == now.toLocalDate()) {
        DateTimeFormatter.ofPattern("h:mm a").format(local)
    } else {
        DateTimeFormatter.ofPattern("MMM d, h:mm a").format(local)
    }
}

// Tap target for theme dots; long-press mirrors tap for a simple affordance.
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Modifier.themeTap(onClick: () -> Unit): Modifier =
    this.combinedClickable(onClick = onClick, onLongClick = onClick)
