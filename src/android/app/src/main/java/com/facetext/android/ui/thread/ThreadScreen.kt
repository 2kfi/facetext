@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package com.facetext.android.ui.thread

import android.content.ContentValues
import android.content.Context
import android.graphics.BitmapFactory
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.widget.Toast
import android.widget.VideoView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.facetext.android.data.api.MediaClient
import com.facetext.android.data.api.PickedMedia
import com.facetext.android.data.model.ConversationKind
import com.facetext.android.data.model.MessageDTO
import com.facetext.android.data.model.ReactionDTO
import com.facetext.android.data.thread.ThreadThemeId
import com.facetext.android.ui.common.motionTween
import com.facetext.android.ui.common.pressScaleEffect
import com.facetext.android.ui.common.rememberPressScale
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val LiveRed = Color(0xFFE11D48)
private val LiveGreen = Color(0xFF16A34A)

@Composable
fun ThreadScreen(
    viewModel: ThreadViewModel,
    meta: ThreadMeta,
    onBack: () -> Unit,
) {
    val state by viewModel.state.collectAsState()
    val listState = rememberLazyListState()
    var lastCount by remember { mutableIntStateOf(-1) }
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()

    DisposableEffect(viewModel) {
        viewModel.onScreenVisible()
        onDispose { viewModel.onScreenHidden() }
    }

    fun pickAndSend(uri: Uri?) {
        if (uri == null) return
        scope.launch {
            val picked = runCatching {
                withContext(Dispatchers.IO) { viewModel.readPickedMedia(uri) }
            }.getOrElse {
                viewModel.reportUploadError("Unsupported or unreadable file.")
                return@launch
            }
            viewModel.sendMedia(picked)
        }
    }

    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { pickAndSend(it) }
    val pickVideo = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { pickAndSend(it) }
    val pickVoice = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { pickAndSend(it) }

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
            live = state.live,
            onBack = onBack,
            onThemeChange = viewModel::setTheme,
            onStartLive = viewModel::startLiveCall,
            onAcceptLive = viewModel::acceptLiveCall,
            onDeclineLive = viewModel::declineLiveCall,
            onEndLive = { viewModel.endLiveCall() },
        )
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f))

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
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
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
                            val media = message.mediaId?.let { state.media[it] }
                            val reactions = state.reactionsByMessage[message.id].orEmpty()
                            MessageBubble(
                                message = message,
                                isMine = isMine,
                                replyPreview = replyPreview(replyTo, state.myUserId),
                                media = media,
                                reactions = reactions,
                                myUserId = state.myUserId,
                                palette = palette,
                                onReply = { viewModel.setReplyTo(message) },
                                onToggleHeart = { viewModel.toggleHeart(message.id) },
                                onSetReaction = { emoji -> viewModel.setReaction(message.id, emoji) },
                                onCopy = {
                                    val text = message.body?.takeIf { it.isNotBlank() }
                                    if (text != null) {
                                        clipboard.setText(AnnotatedString(text))
                                        Toast.makeText(context, "Copied", Toast.LENGTH_SHORT).show()
                                    } else {
                                        Toast.makeText(context, "Nothing to copy", Toast.LENGTH_SHORT).show()
                                    }
                                },
                                onEnsureMedia = { message.mediaId?.let(viewModel::ensureMedia) },
                                onDownloadMedia = { mediaId ->
                                    val cached = viewModel.cachedMedia(mediaId)
                                    if (cached == null) {
                                        viewModel.ensureMedia(mediaId)
                                        Toast.makeText(context, "Loading media...", Toast.LENGTH_SHORT).show()
                                    } else {
                                        saveMediaToDownloads(context, cached)
                                    }
                                },
                                modifier = Modifier.animateItem(),
                            )
                        }
                    }
                }
            }

            androidx.compose.animation.AnimatedVisibility(
                visible = state.live.phase != LivePhase.IDLE,
                enter = fadeIn(motionTween(180)) + slideInHorizontally(animationSpec = motionTween()) { it / 8 },
                exit = fadeOut(motionTween(120)) + slideOutHorizontally(animationSpec = motionTween()) { it / 8 },
            ) {
                LiveOverlay(
                    live = state.live,
                    myUserId = state.myUserId,
                    peerLabel = meta.label,
                    messages = state.messages,
                    onSendReaction = { viewModel.sendLiveReaction() },
                    onEnd = { viewModel.endLiveCall() },
                )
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
            uploading = state.uploading,
            sendError = state.sendError,
            uploadError = state.uploadError,
            replyTo = state.replyTo,
            myUserId = state.myUserId,
            palette = palette,
            onDraftChange = viewModel::onDraftChange,
            onSend = viewModel::send,
            onClearReply = viewModel::clearReply,
            onPickPhoto = { pickPhoto.launch(arrayOf("image/jpeg", "image/png", "image/webp")) },
            onPickVideo = { pickVideo.launch(arrayOf("video/mp4", "video/webm", "video/quicktime")) },
            onPickVoice = { pickVoice.launch(arrayOf("audio/*")) },
        )
    }
}

@Composable
private fun ThreadHeader(
    meta: ThreadMeta,
    theme: ThreadThemeId,
    live: LiveCallUiState,
    onBack: () -> Unit,
    onThemeChange: (ThreadThemeId) -> Unit,
    onStartLive: () -> Unit,
    onAcceptLive: () -> Unit,
    onDeclineLive: () -> Unit,
    onEndLive: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconCircleButton(
                label = "←",
                contentDesc = "Back to inbox",
                onClick = onBack,
                container = Color.Transparent,
                content = MaterialTheme.colorScheme.onSurface,
            )
            Spacer(Modifier.width(6.dp))
            Box {
                Avatar(label = meta.label, avatarUrl = meta.avatarUrl, size = 40)
                if (live.peerPresent || meta.kind == ConversationKind.DM) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .size(12.dp)
                            .clip(CircleShape)
                            .background(if (live.peerPresent) LiveGreen else MaterialTheme.colorScheme.outlineVariant)
                            .padding(2.dp),
                    ) {
                        Box(Modifier.fillMaxSize().clip(CircleShape).background(if (live.peerPresent) LiveGreen else MaterialTheme.colorScheme.outlineVariant))
                    }
                }
            }
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    meta.label,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                val status = when {
                    meta.kind == ConversationKind.GROUP -> "Group"
                    live.phase == LivePhase.LIVE -> "Live now"
                    live.phase == LivePhase.CONNECTING || live.phase == LivePhase.OUTGOING -> "Connecting live..."
                    live.phase == LivePhase.INCOMING -> "Incoming live call"
                    live.peerPresent -> "Active now"
                    else -> "Direct message"
                }
                Text(
                    status,
                    style = MaterialTheme.typography.labelSmall,
                    color = if (live.peerPresent || live.phase != LivePhase.IDLE) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            if (meta.peerUserId != null && meta.kind == ConversationKind.DM) {
                when (live.phase) {
                    LivePhase.IDLE -> {
                        LivePillButton(
                            label = "Live",
                            onClick = onStartLive,
                            enabled = live.peerPresent,
                        )
                    }
                    LivePhase.INCOMING -> {
                        LivePillButton(label = "Join", onClick = onAcceptLive, enabled = true)
                        Spacer(Modifier.width(6.dp))
                        TextButton(onClick = onDeclineLive) {
                            Text("Decline", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
                        }
                    }
                    LivePhase.OUTGOING, LivePhase.CONNECTING, LivePhase.LIVE -> {
                        LivePillButton(label = "End", onClick = onEndLive, enabled = true, destructive = true)
                    }
                }
                Spacer(Modifier.width(6.dp))
            }

            Surface(
                onClick = { /* theme row is below; this is a visual affordance */ },
                shape = CircleShape,
                color = Color.Transparent,
                enabled = false,
            ) {
                Box(Modifier.size(36.dp), contentAlignment = Alignment.Center) {
                    Text("◐", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 18.sp)
                }
            }
        }

        Spacer(Modifier.height(8.dp))
        Row(
            modifier = Modifier
                .padding(start = 4.dp)
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "Theme",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            ThreadThemeId.entries.forEach { option ->
                ThemeDot(option = option, selected = option == theme, onClick = { onThemeChange(option) })
            }
        }
    }
}

@Composable
private fun IconCircleButton(
    label: String,
    contentDesc: String,
    onClick: () -> Unit,
    container: Color = MaterialTheme.colorScheme.surfaceContainerHigh,
    content: Color = MaterialTheme.colorScheme.onSurface,
) {
    val (interaction, scale) = rememberPressScale(pressedScale = 0.92f)
    Surface(
        onClick = onClick,
        interactionSource = interaction,
        shape = CircleShape,
        color = container,
        modifier = Modifier.pressScaleEffect(scale),
    ) {
        Box(
            modifier = Modifier
                .size(40.dp)
                .semantics { contentDescription = contentDesc },
            contentAlignment = Alignment.Center,
        ) {
            Text(label, color = content, style = MaterialTheme.typography.titleMedium)
        }
    }
}

@Composable
private fun LivePillButton(
    label: String,
    onClick: () -> Unit,
    enabled: Boolean,
    destructive: Boolean = false,
) {
    val bg = if (destructive || label == "Live" || label == "Join") LiveRed else MaterialTheme.colorScheme.surfaceVariant
    val fg = if (destructive || label == "Live" || label == "Join") Color.White else MaterialTheme.colorScheme.onSurface
    val (interaction, scale) = rememberPressScale(enabled = enabled, pressedScale = 0.95f)
    Surface(
        onClick = onClick,
        enabled = enabled,
        interactionSource = interaction,
        shape = RoundedCornerShape(999.dp),
        color = if (enabled) bg else bg.copy(alpha = 0.45f),
        modifier = Modifier.pressScaleEffect(scale),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (label == "Live" || label == "Join") {
                Box(Modifier.size(8.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.9f)))
            }
            Text(
                label,
                color = if (enabled) fg else fg.copy(alpha = 0.7f),
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ThemeDot(option: ThreadThemeId, selected: Boolean, onClick: () -> Unit) {
    val p = threadPalette(option)
    val bg by animateColorAsState(
        targetValue = if (selected) MaterialTheme.colorScheme.surfaceContainerHigh else Color.Transparent,
        animationSpec = motionTween(180),
        label = "themeDotBg",
    )
    val dotSize by androidx.compose.animation.core.animateDpAsState(
        targetValue = if (selected) 24.dp else 20.dp,
        animationSpec = motionTween(180),
        label = "themeDotSize",
    )
    val (interaction, scale) = rememberPressScale(pressedScale = 0.94f)
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .pressScaleEffect(scale)
            .clip(RoundedCornerShape(8.dp))
            .background(bg)
            .combinedClickable(
                interactionSource = interaction,
                indication = null,
                onClick = onClick,
                onLongClick = onClick,
            )
            .semantics { contentDescription = "${option.label} theme${if (selected) ", selected" else ""}" },
    ) {
        Box(
            modifier = Modifier
                .padding(horizontal = 8.dp, vertical = 8.dp)
                .size(dotSize)
                .clip(CircleShape)
                .background(p.ownBubble),
            contentAlignment = Alignment.Center,
        ) {
            androidx.compose.animation.AnimatedVisibility(
                visible = selected,
                enter = scaleIn(initialScale = 0.4f, animationSpec = motionTween(150)) + fadeIn(motionTween(120)),
                exit = scaleOut(targetScale = 0.4f, animationSpec = motionTween(120)) + fadeOut(motionTween(120)),
            ) {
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
            modifier = Modifier.padding(bottom = 8.dp, start = 8.dp, end = 8.dp),
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MessageBubble(
    message: MessageDTO,
    isMine: Boolean,
    replyPreview: String?,
    media: MediaEntry?,
    reactions: List<ReactionDTO>,
    myUserId: String,
    palette: ThreadPalette,
    onReply: () -> Unit,
    onToggleHeart: () -> Unit,
    onSetReaction: (String) -> Unit,
    onCopy: () -> Unit,
    onEnsureMedia: () -> Unit,
    onDownloadMedia: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val bubbleColor = if (isMine) palette.ownBubble else palette.otherBubble
    val textColor = if (isMine) palette.ownText else palette.otherText
    val shape = RoundedCornerShape(
        topStart = 16.dp,
        topEnd = 16.dp,
        bottomStart = if (isMine) 16.dp else 6.dp,
        bottomEnd = if (isMine) 6.dp else 16.dp,
    )
    var showActions by remember(message.id) { mutableStateOf(false) }
    var showBurst by remember(message.id) { mutableStateOf(false) }

    LaunchedEffect(showBurst, message.id) {
        if (showBurst) {
            delay(700)
            showBurst = false
        }
    }

    if (showActions) {
        MessageActionsDialog(
            message = message,
            reactions = reactions,
            myUserId = myUserId,
            onDismiss = { showActions = false },
            onReply = {
                showActions = false
                onReply()
            },
            onCopy = {
                showActions = false
                onCopy()
            },
            onDownload = {
                showActions = false
                message.mediaId?.let { onDownloadMedia(it) }
            },
            onReact = { emoji ->
                showActions = false
                onSetReaction(emoji)
            },
        )
    }

    Column(
        modifier = modifier.fillMaxWidth().animateContentSize(animationSpec = motionTween(180)),
        horizontalAlignment = if (isMine) Alignment.End else Alignment.Start,
    ) {
        androidx.compose.animation.AnimatedVisibility(
            visible = !replyPreview.isNullOrBlank() && isMine,
            enter = fadeIn(motionTween(120)) + scaleIn(initialScale = 0.96f, animationSpec = motionTween(120)),
            exit = fadeOut(motionTween(120)),
        ) {
            if (!replyPreview.isNullOrBlank()) {
                Column {
                    ReplyPreviewChip(preview = replyPreview, alignEnd = true)
                    Spacer(Modifier.height(4.dp))
                }
            }
        }
        Box(contentAlignment = Alignment.Center) {
            val (bubbleInteraction, bubbleScale) = rememberPressScale(pressedScale = 0.985f)
            Surface(
                color = bubbleColor,
                shape = shape,
                border = if (isMine) null else BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f)),
                shadowElevation = 0.dp,
                modifier = Modifier
                    .widthIn(max = 296.dp)
                    .pressScaleEffect(bubbleScale)
                    .combinedClickable(
                        interactionSource = bubbleInteraction,
                        indication = null,
                        onClick = onReply,
                        onDoubleClick = {
                            onToggleHeart()
                            showBurst = true
                        },
                        onLongClick = { showActions = true },
                    )
                    .semantics {
                        contentDescription = if (isMine) "Your message. Double tap to react. Long press for options."
                        else "Message. Double tap to react. Long press for options."
                    },
            ) {
                Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                    if (!replyPreview.isNullOrBlank() && !isMine) {
                        Text(
                            replyPreview,
                            style = MaterialTheme.typography.labelSmall,
                            color = textColor.copy(alpha = 0.82f),
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .padding(bottom = 6.dp)
                                .clip(RoundedCornerShape(6.dp))
                                .background(textColor.copy(alpha = 0.08f))
                                .padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                    val body = message.body?.takeIf { it.isNotBlank() }
                    if (body != null) {
                        Text(text = body, style = MaterialTheme.typography.bodyMedium, color = textColor, lineHeight = 20.sp)
                    }
                    if (message.mediaId != null) {
                        if (body != null) Spacer(Modifier.height(8.dp))
                        MediaAttachment(
                            mediaId = message.mediaId,
                            entry = media,
                            textColor = textColor,
                            onEnsure = onEnsureMedia,
                            onDownload = { onDownloadMedia(message.mediaId) },
                        )
                    } else if (body == null) {
                        Text(text = "", style = MaterialTheme.typography.bodyMedium, color = textColor)
                    }
                }
            }

            androidx.compose.animation.AnimatedVisibility(
                visible = showBurst,
                enter = scaleIn(initialScale = 0.4f) + fadeIn(),
                exit = scaleOut(targetScale = 1.2f) + fadeOut(),
            ) {
                Text("❤", style = MaterialTheme.typography.headlineLarge)
            }
        }

        androidx.compose.animation.AnimatedVisibility(
            visible = reactions.isNotEmpty(),
            enter = fadeIn(motionTween(120)) + scaleIn(initialScale = 0.9f, animationSpec = motionTween(150)),
            exit = fadeOut(motionTween(120)),
        ) {
            Column {
                Spacer(Modifier.height(4.dp))
                ReactionChips(
                    reactions = reactions,
                    myUserId = myUserId,
                    alignEnd = isMine,
                    onClick = { showActions = true },
                )
            }
        }

        Spacer(Modifier.height(4.dp))
        Text(
            formatMessageTime(message.createdAt),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 8.dp),
        )
    }
}

@Composable
private fun ReplyPreviewChip(preview: String, alignEnd: Boolean) {
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = if (alignEnd) Arrangement.End else Arrangement.Start) {
        Box(
            modifier = Modifier
                .widthIn(max = 280.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(MaterialTheme.colorScheme.surfaceContainerLow)
                .padding(start = 0.dp)
        ) {
            Row {
                Box(
                    Modifier
                        .width(3.dp)
                        .height(28.dp)
                        .background(LiveRed.copy(alpha = 0.75f))
                )
                Text(
                    preview,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                )
            }
        }
    }
}

@Composable
private fun ReactionChips(
    reactions: List<ReactionDTO>,
    myUserId: String,
    alignEnd: Boolean,
    onClick: () -> Unit,
) {
    val grouped = reactions.groupBy { it.emoji }.entries.toList()
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .combinedClickableNoRipple(onClick = onClick),
        horizontalArrangement = Arrangement.spacedBy(6.dp, if (alignEnd) Alignment.End else Alignment.Start),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        grouped.forEach { (emoji, items) ->
            val mine = items.any { it.userId == myUserId }
            Surface(
                color = if (mine) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                shape = RoundedCornerShape(999.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f)),
            ) {
                Text(
                    text = if (items.size > 1) "$emoji ${items.size}" else emoji,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (mine) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Modifier.combinedClickableNoRipple(onClick: () -> Unit): Modifier =
    this.combinedClickable(onClick = onClick, onLongClick = onClick)

@Composable
private fun MessageActionsDialog(
    message: MessageDTO,
    reactions: List<ReactionDTO>,
    myUserId: String,
    onDismiss: () -> Unit,
    onReply: () -> Unit,
    onCopy: () -> Unit,
    onDownload: () -> Unit,
    onReact: (String) -> Unit,
) {
    val quick = listOf("❤", "😂", "😮", "😢", "😡", "👍")
    val myEmoji = reactions.firstOrNull { it.userId == myUserId }?.emoji
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
        title = { Text("Message") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("React", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    quick.forEach { emoji ->
                        val selected = myEmoji == emoji
                        TextButton(onClick = { onReact(emoji) }) {
                            Text(text = if (selected) "$emoji ✓" else emoji, style = MaterialTheme.typography.titleMedium)
                        }
                    }
                }
                HorizontalDivider()
                TextButton(onClick = onReply, modifier = Modifier.fillMaxWidth()) { Text("Reply") }
                TextButton(
                    onClick = onCopy,
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !message.body.isNullOrBlank(),
                ) { Text("Copy") }
                if (message.mediaId != null) {
                    TextButton(onClick = onDownload, modifier = Modifier.fillMaxWidth()) { Text("Download") }
                }
            }
        },
    )
}

@Composable
private fun MediaAttachment(
    mediaId: String,
    entry: MediaEntry?,
    textColor: Color,
    onEnsure: () -> Unit,
    onDownload: () -> Unit,
) {
    LaunchedEffect(mediaId) { onEnsure() }

    val path = entry?.localPath
    val mime = entry?.mimeType ?: ""
    when {
        entry?.loading == true -> {
            Text("Loading media...", style = MaterialTheme.typography.bodySmall, color = textColor.copy(alpha = 0.85f))
        }
        entry?.error != null -> {
            Column {
                Text(entry.error, style = MaterialTheme.typography.bodySmall, color = textColor.copy(alpha = 0.85f))
                TextButton(onClick = onEnsure) { Text("Retry") }
            }
        }
        path == null -> {
            Text("Media", style = MaterialTheme.typography.bodySmall, color = textColor.copy(alpha = 0.85f))
        }
        mime.startsWith("image/") -> {
            ImageAttachment(path = path, textColor = textColor, onDownload = onDownload)
        }
        mime.startsWith("audio/") -> {
            AudioAttachment(path = path, textColor = textColor, onDownload = onDownload)
        }
        mime.startsWith("video/") -> {
            VideoAttachment(path = path, textColor = textColor, onDownload = onDownload)
        }
        else -> {
            Column {
                Text("Attachment", style = MaterialTheme.typography.bodySmall, color = textColor)
                TextButton(onClick = onDownload) { Text("Download") }
            }
        }
    }
}

@Composable
private fun ImageAttachment(path: String, textColor: Color, onDownload: () -> Unit) {
    var bitmap by remember(path) { mutableStateOf<android.graphics.Bitmap?>(null) }
    var loaded by remember(path) { mutableStateOf(false) }
    LaunchedEffect(path) {
        bitmap = withContext(Dispatchers.IO) { decodeBitmap(path) }
        loaded = true
    }
    Column {
        val bmp = bitmap
        if (bmp != null) {
            Image(
                bitmap = bmp.asImageBitmap(),
                contentDescription = "Photo message",
                modifier = Modifier
                    .fillMaxWidth()
                    .height(180.dp)
                    .clip(RoundedCornerShape(10.dp)),
                contentScale = ContentScale.Crop,
            )
        } else {
            Text(
                if (loaded) "Photo unavailable" else "Loading photo...",
                style = MaterialTheme.typography.bodySmall,
                color = textColor.copy(alpha = 0.85f),
            )
        }
        TextButton(onClick = onDownload) { Text("Download") }
    }
}

@Composable
private fun AudioAttachment(path: String, textColor: Color, onDownload: () -> Unit) {
    var playing by remember(path) { mutableStateOf(false) }
    var preparing by remember(path) { mutableStateOf(false) }
    var prepared by remember(path) { mutableStateOf(false) }
    var playerError by remember(path) { mutableStateOf<String?>(null) }
    val player = remember(path) { MediaPlayer() }

    DisposableEffect(path) {
        onDispose {
            runCatching { player.stop() }
            runCatching { player.release() }
        }
    }

    Column {
        Text("Voice note", style = MaterialTheme.typography.labelMedium, color = textColor)
        if (playerError != null) {
            Text(playerError ?: "", style = MaterialTheme.typography.bodySmall, color = textColor.copy(alpha = 0.85f))
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(
                onClick = {
                    try {
                        if (playing) {
                            player.pause()
                            playing = false
                        } else if (prepared) {
                            player.start()
                            playing = true
                            playerError = null
                        } else if (!preparing) {
                            preparing = true
                            playerError = null
                            player.reset()
                            player.setDataSource(path)
                            player.setOnPreparedListener { mp ->
                                preparing = false
                                prepared = true
                                runCatching { mp.start() }
                                    .onSuccess { playing = true }
                                    .onFailure {
                                        playing = false
                                        playerError = "Could not play audio."
                                    }
                            }
                            player.setOnCompletionListener { playing = false }
                            player.setOnErrorListener { _, _, _ ->
                                preparing = false
                                prepared = false
                                playing = false
                                playerError = "Could not play audio."
                                true
                            }
                            player.prepareAsync()
                        }
                    } catch (_: Exception) {
                        preparing = false
                        prepared = false
                        playing = false
                        playerError = "Could not play audio."
                    }
                },
                enabled = !preparing,
            ) { Text(if (preparing) "Loading..." else if (playing) "Pause" else "Play") }
            TextButton(onClick = onDownload) { Text("Download") }
        }
    }
}

@Composable
private fun VideoAttachment(path: String, textColor: Color, onDownload: () -> Unit) {
    var showPlayer by remember(path) { mutableStateOf(false) }
    Column {
        Text("Video message", style = MaterialTheme.typography.labelMedium, color = textColor)
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { showPlayer = true }) { Text("Play video") }
            TextButton(onClick = onDownload) { Text("Download") }
        }
    }
    if (showPlayer) {
        VideoPlayerDialog(path = path, onDismiss = { showPlayer = false })
    }
}

@Composable
private fun VideoPlayerDialog(path: String, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
        title = { Text("Video") },
        text = {
            AndroidView(
                factory = { ctx ->
                    VideoView(ctx).apply {
                        setVideoPath(path)
                        setOnPreparedListener { mp ->
                            mp.isLooping = false
                            start()
                        }
                        setOnErrorListener { _, _, _ -> true }
                    }
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(240.dp),
                onRelease = { it.stopPlayback() },
            )
        },
    )
}

private fun saveMediaToDownloads(context: Context, cached: Pair<File, String>?) {
    if (cached == null) {
        Toast.makeText(context, "Media not loaded yet.", Toast.LENGTH_SHORT).show()
        return
    }
    val (file, mimeType) = cached
    try {
        val name = "facetext-${file.name}"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/FaceText")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Could not create download.")
            resolver.openOutputStream(uri)?.use { out -> file.inputStream().use { it.copyTo(out) } }
                ?: throw IllegalStateException("Could not write download.")
            values.clear()
            values.put(MediaStore.Downloads.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            Toast.makeText(context, "Saved to Downloads/FaceText", Toast.LENGTH_SHORT).show()
        } else {
            val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.cacheDir
            val outFile = File(dir, name)
            file.copyTo(outFile, overwrite = true)
            Toast.makeText(context, "Saved to ${outFile.absolutePath}", Toast.LENGTH_LONG).show()
        }
    } catch (_: Exception) {
        Toast.makeText(context, "Could not save media.", Toast.LENGTH_SHORT).show()
    }
}

@Composable
private fun ComposerBar(
    draft: String,
    sending: Boolean,
    uploading: Boolean,
    sendError: String?,
    uploadError: String?,
    replyTo: MessageDTO?,
    myUserId: String,
    palette: ThreadPalette,
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    onClearReply: () -> Unit,
    onPickPhoto: () -> Unit,
    onPickVideo: () -> Unit,
    onPickVoice: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .animateContentSize(animationSpec = motionTween(180)),
    ) {
        androidx.compose.animation.AnimatedVisibility(
            visible = replyTo != null,
            enter = fadeIn(motionTween(120)) + scaleIn(initialScale = 0.96f, animationSpec = motionTween(150)),
            exit = fadeOut(motionTween(120)),
        ) {
            if (replyTo != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 8.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .background(palette.otherBubble)
                        .padding(horizontal = 8.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.width(4.dp).height(32.dp).clip(RoundedCornerShape(999.dp)).background(palette.ownBubble.copy(alpha = 0.8f)))
                    Spacer(Modifier.width(8.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            if (replyTo.senderId == myUserId) "Replying to yourself" else "Replying",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = palette.otherText,
                        )
                        Text(
                            replyTo.body?.takeIf { it.isNotBlank() } ?: if (replyTo.mediaId != null) "Media" else "Message",
                            style = MaterialTheme.typography.bodySmall,
                            color = palette.otherText.copy(alpha = 0.85f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    TextButton(onClick = onClearReply) { Text("Cancel") }
                }
            }
        }
        if (sendError != null) {
            Text(sendError, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(bottom = 8.dp))
        }
        if (uploadError != null) {
            Text(uploadError, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(bottom = 8.dp))
        }
        androidx.compose.animation.AnimatedVisibility(visible = uploading) {
            Text("Uploading media...", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 8.dp))
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AttachPill("Photo", onClick = onPickPhoto, enabled = !uploading && !sending)
            AttachPill("Video", onClick = onPickVideo, enabled = !uploading && !sending)
            AttachPill("Audio", onClick = onPickVoice, enabled = !uploading && !sending)
        }
        Spacer(Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Bottom,
        ) {
            OutlinedTextField(
                value = draft,
                onValueChange = onDraftChange,
                modifier = Modifier.weight(1f),
                placeholder = { Text("Message...", color = MaterialTheme.colorScheme.onSurfaceVariant) },
                minLines = 1,
                maxLines = 5,
                shape = RoundedCornerShape(24.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                    focusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                    unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f),
                ),
            )
            Spacer(Modifier.width(8.dp))
            val canSend = draft.trim().isNotEmpty() && !sending && !uploading
            val (sendInteraction, sendScale) = rememberPressScale(enabled = canSend, pressedScale = 0.9f)
            Surface(
                onClick = onSend,
                enabled = canSend,
                interactionSource = sendInteraction,
                shape = CircleShape,
                color = if (canSend) palette.ownBubble else MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.pressScaleEffect(sendScale),
            ) {
                Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                    AnimatedContent(
                        targetState = sending,
                        transitionSpec = { fadeIn(motionTween(120)) togetherWith fadeOut(motionTween(120)) },
                        label = "sendIcon",
                    ) { isSending ->
                        Text(
                            if (isSending) "…" else "↑",
                            color = if (canSend || isSending) palette.ownText else MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun AttachPill(label: String, onClick: () -> Unit, enabled: Boolean) {
    val (interaction, scale) = rememberPressScale(enabled = enabled, pressedScale = 0.96f)
    Surface(
        onClick = onClick,
        enabled = enabled,
        interactionSource = interaction,
        shape = RoundedCornerShape(999.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f)),
        modifier = Modifier.pressScaleEffect(scale),
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelMedium,
            color = if (enabled) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
    }
}

@Composable
private fun Avatar(label: String, avatarUrl: String?, size: Int) {
    val unusedAvatarUrl = avatarUrl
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
            otherBubble = scheme.surfaceContainerHigh,
            otherText = scheme.onSurface,
        )
        ThreadThemeId.OCEAN -> ThreadPalette(
            backdrop = scheme.surface,
            ownBubble = Color(0xFF1E6FA3),
            ownText = Color(0xFFFFFFFF),
            otherBubble = scheme.surfaceContainerHigh,
            otherText = scheme.onSurface,
        )
        ThreadThemeId.SUNSET -> ThreadPalette(
            backdrop = scheme.surface,
            ownBubble = Color(0xFFC45A2A),
            ownText = Color(0xFFFFFFFF),
            otherBubble = scheme.surfaceContainerHigh,
            otherText = scheme.onSurface,
        )
        ThreadThemeId.LAVENDER -> ThreadPalette(
            backdrop = scheme.surface,
            ownBubble = Color(0xFF7A5CC6),
            ownText = Color(0xFFFFFFFF),
            otherBubble = scheme.surfaceContainerHigh,
            otherText = scheme.onSurface,
        )
        ThreadThemeId.ROSE -> ThreadPalette(
            backdrop = scheme.surface,
            ownBubble = Color(0xFFD45C8C),
            ownText = Color(0xFFFFFFFF),
            otherBubble = scheme.surfaceContainerHigh,
            otherText = scheme.onSurface,
        )
        ThreadThemeId.GRAPHITE -> ThreadPalette(
            backdrop = scheme.surface,
            ownBubble = Color(0xFF3A3F45),
            ownText = Color(0xFFF5F5F5),
            otherBubble = scheme.surfaceContainerHigh,
            otherText = scheme.onSurface,
        )
    }
}

private fun replyPreview(message: MessageDTO?, myUserId: String): String? {
    if (message == null) return null
    val who = if (message.senderId == myUserId) "You" else "Reply"
    val body = message.body?.takeIf { it.isNotBlank() }
        ?: if (message.mediaId != null) "Media" else "Message"
    return "$who: $body"
}

private fun initials(label: String): String {
    val parts = label.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    val first = parts.getOrNull(0)?.firstOrNull()?.uppercaseChar()?.toString() ?: "?"
    val second = parts.getOrNull(1)?.firstOrNull()?.uppercaseChar()?.toString()
        ?: parts.getOrNull(0)?.drop(1)?.firstOrNull()?.uppercaseChar()?.toString() ?: ""
    return (first + second)
}

private fun decodeBitmap(path: String, maxPx: Int = 1280): android.graphics.Bitmap? {
    return runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path, bounds)
        var sample = 1
        while ((bounds.outWidth / sample) > maxPx || (bounds.outHeight / sample) > maxPx) sample *= 2
        BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample })
    }.getOrNull()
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
