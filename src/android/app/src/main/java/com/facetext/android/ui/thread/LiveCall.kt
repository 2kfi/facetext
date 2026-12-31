package com.facetext.android.ui.thread

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.facetext.android.data.model.MessageDTO
import com.facetext.android.data.model.RtcConfig

/**
 * Ticket 19 (source scaffold): video-only 1:1 live call wiring.
 *
 * VIDEO-ONLY INVARIANT:
 * - No RECORD_AUDIO permission, no audio track/source/capture, no mic prompt.
 * - Real media transport requires a WebRTC Android SDK (e.g. stream-webrtc-android /
 *   org.webrtc) + a camera capturer (Camera2/CameraX). Those deps are NOT added in this
 *   ticket (no gradle changes). This file defines the seam to plug them in.
 */
enum class LivePhase { IDLE, OUTGOING, INCOMING, CONNECTING, LIVE }

data class LivePeerDraft(
    val senderId: String,
    val seq: Long,
    val text: String,
    val updatedAtMs: Long,
)

data class LiveReactionBurst(
    val id: String,
    val senderId: String,
    val reaction: String,
    val createdAtMs: Long,
)

data class LiveCallUiState(
    val phase: LivePhase = LivePhase.IDLE,
    val sessionId: String? = null,
    val peerUserId: String? = null,
    val peerPresent: Boolean = false,
    val error: String? = null,
    val hasRemoteVideo: Boolean = false,
    val hasLocalVideo: Boolean = false,
    val peerDrafts: List<LivePeerDraft> = emptyList(),
    val reactions: List<LiveReactionBurst> = emptyList(),
    // True when a real WebRTC transport is attached (false in this scaffold).
    val transportReady: Boolean = false,
)

/** Plug point for a real org.webrtc PeerConnection + Camera2/CameraX video capturer. */
interface LiveCallTransport {
    /** Bind UI surfaces; implementation owns attach/detach. No audio track creation. */
    fun bind(localRenderer: Any?, remoteRenderer: Any?)
    fun setIceCandidateHandler(handler: ((candidate: String, sdpMid: String?, sdpMLineIndex: Int?) -> Unit)?) {}
    fun setRemoteVideoTrackHandler(handler: ((track: Any?) -> Unit)?) {}
    suspend fun startLocalVideoCapture()
    suspend fun createOffer(rtcConfig: RtcConfig): String
    suspend fun acceptOffer(rtcConfig: RtcConfig, remoteSdp: String): String
    suspend fun acceptAnswer(remoteSdp: String)
    suspend fun addIceCandidate(candidate: String, sdpMid: String?, sdpMLineIndex: Int?)
    fun close()
}

/** Stub used until WebRTC SDK is added. Keeps protocol/UI state testable without media. */
class NoopLiveCallTransport : LiveCallTransport {
    override fun bind(localRenderer: Any?, remoteRenderer: Any?) = Unit
    override suspend fun startLocalVideoCapture() = Unit
    override suspend fun createOffer(rtcConfig: RtcConfig): String =
        throw UnsupportedOperationException("WebRTC SDK not wired (Ticket 19 scaffold)")
    override suspend fun acceptOffer(rtcConfig: RtcConfig, remoteSdp: String): String =
        throw UnsupportedOperationException("WebRTC SDK not wired (Ticket 19 scaffold)")
    override suspend fun acceptAnswer(remoteSdp: String) = Unit
    override suspend fun addIceCandidate(candidate: String, sdpMid: String?, sdpMLineIndex: Int?) = Unit
    override fun close() = Unit
}

private val LiveRed = Color(0xFFE11D48)
private val LiveGreen = Color(0xFF16A34A)
private val LiveScrimTop = Color(0xCC0C0E16)
private val LiveScrimBottom = Color(0xF20C0E16)

@Composable
fun LiveOverlay(
    live: LiveCallUiState,
    myUserId: String,
    peerLabel: String,
    messages: List<MessageDTO>,
    onSendReaction: () -> Unit,
    onEnd: () -> Unit,
) {
    // VIDEO-ONLY INVARIANT: this UI never requests/captures audio; real transport must
    // attach video tracks only (no audio track/source). WebRTC SDK not added in this ticket.
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF11131B)),
    ) {
        // Remote video surface placeholder (real renderer when SDK wired).
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF1D1F27)),
            contentAlignment = Alignment.Center,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Box(
                    modifier = Modifier
                        .size(72.dp)
                        .clip(CircleShape)
                        .background(Color(0xFF282A32)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        peerLabel.take(1).uppercase(),
                        color = Color(0xFFE1E2ED),
                        style = MaterialTheme.typography.headlineMedium,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Spacer(Modifier.height(12.dp))
                Text(
                    when {
                        live.hasRemoteVideo -> peerLabel
                        live.phase == LivePhase.OUTGOING -> "Calling…"
                        live.phase == LivePhase.INCOMING -> "Incoming call…"
                        live.phase == LivePhase.CONNECTING -> "Connecting…"
                        else -> "Waiting for peer video"
                    },
                    color = Color(0xFFE1E2ED),
                    style = MaterialTheme.typography.titleMedium,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    "WebRTC video surface (SDK scaffold)",
                    color = Color(0xFFC3C6D7),
                    style = MaterialTheme.typography.labelSmall,
                )
            }
        }

        // Top/bottom scrims for legibility (matches Stitch).
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(180.dp)
                .background(Brush.verticalGradient(listOf(LiveScrimTop, Color.Transparent))),
        )
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(320.dp)
                .align(Alignment.BottomCenter)
                .background(Brush.verticalGradient(listOf(Color.Transparent, LiveScrimBottom))),
        )

        // Top header + self PiP.
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
                .align(Alignment.TopStart),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.Top,
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    LiveTopPill {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(LiveRed))
                        Spacer(Modifier.width(8.dp))
                        Text(
                            peerLabel,
                            color = Color(0xFFE1E2ED),
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                LiveTopPill {
                    Text("◌", color = Color(0xFFB4C5FF), fontSize = 12.sp)
                    Spacer(Modifier.width(6.dp))
                    Text(
                        "VIDEO ONLY · NO MIC",
                        color = Color(0xFFC3C6D7),
                        style = MaterialTheme.typography.labelSmall,
                        letterSpacing = 0.2.sp,
                    )
                }
                val status = when (live.phase) {
                    LivePhase.OUTGOING -> "Calling…"
                    LivePhase.INCOMING -> "Incoming call…"
                    LivePhase.CONNECTING -> "Connecting…"
                    LivePhase.LIVE -> if (live.hasRemoteVideo) "Live" else "Waiting for video"
                    LivePhase.IDLE -> ""
                }
                if (status.isNotBlank()) {
                    Text(status, color = Color(0xFFC3C6D7), style = MaterialTheme.typography.labelSmall)
                }
            }

            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(
                    modifier = Modifier
                        .size(width = 96.dp, height = 128.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(Color(0xFF282A32))
                        .then(Modifier),
                ) {
                    Surface(
                        modifier = Modifier.fillMaxSize(),
                        color = Color(0xFF282A32),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(2.dp, Color(0xFF434655)),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(
                                if (live.hasLocalVideo) "You" else "Camera\nvideo only",
                                color = Color(0xFFE1E2ED),
                                style = MaterialTheme.typography.labelSmall,
                                lineHeight = 16.sp,
                            )
                        }
                    }
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .padding(6.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(Color(0xD90C0E16))
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text("You", color = Color(0xFFE1E2ED), style = MaterialTheme.typography.labelSmall)
                    }
                }

                Surface(
                    onClick = onEnd,
                    shape = RoundedCornerShape(999.dp),
                    color = LiveRed,
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("■", color = Color.White, fontSize = 10.sp)
                        Spacer(Modifier.width(6.dp))
                        Text("End", color = Color.White, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }

        // Floating messages + drafts + controls.
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            val recent = messages.takeLast(3)
            recent.forEach { msg ->
                val mine = msg.senderId == myUserId
                val text = msg.body?.takeIf { it.isNotBlank() } ?: if (msg.mediaId != null) "Media" else ""
                if (text.isNotBlank()) {
                    val bubbleBg = if (mine) Color(0xFF2563EB) else Color(0xE61D1F27)
                    val bubbleFg = if (mine) Color(0xFFEEEFFF) else Color(0xFFE1E2ED)
                    val border = if (mine) null else BorderStroke(1.dp, Color(0xFF434655))
                    Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
                        Surface(color = bubbleBg, shape = RoundedCornerShape(14.dp), border = border) {
                            Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp).widthIn(max = 280.dp)) {
                                if (!mine) {
                                    Text(peerLabel, color = Color(0xFFB4C5FF), style = MaterialTheme.typography.labelSmall)
                                }
                                Text(text, color = bubbleFg, style = MaterialTheme.typography.bodyMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }

            // Ephemeral ghost drafts (never persisted/logged) — matches "TYPING LIVE" design.
            live.peerDrafts.forEach { d ->
                Surface(
                    color = Color(0xF2282A32),
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, Color(0xFFB4C5FF)),
                    modifier = Modifier.widthIn(max = 320.dp),
                ) {
                    Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(6.dp).clip(CircleShape).background(LiveGreen))
                            Spacer(Modifier.width(6.dp))
                            Text(
                                "${peerLabel.uppercase()} TYPING LIVE",
                                color = Color(0xFFB4C5FF),
                                style = MaterialTheme.typography.labelSmall,
                                letterSpacing = 0.3.sp,
                            )
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(
                            d.text,
                            color = Color(0xFFE1E2ED),
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            if (live.error != null) {
                Text(
                    live.error,
                    color = Color(0xFFFFB4AB),
                    style = MaterialTheme.typography.labelSmall,
                    modifier = Modifier.padding(vertical = 2.dp),
                )
            }

            // Quick live reactions (visual chips) + heart action.
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    LiveChip("Pull up")
                    LiveChip("W")
                    LiveChip("2 mins")
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    live.reactions.takeLast(3).forEach { r ->
                        Text(r.reaction, fontSize = 20.sp)
                    }
                }
            }

            // Live controls: reaction send + end affordance (composer lives in thread; this is overlay).
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    color = Color(0xE61D1F27),
                    shape = RoundedCornerShape(999.dp),
                    border = BorderStroke(1.dp, Color(0xFF434655)),
                    modifier = Modifier.weight(1f),
                ) {
                    Text(
                        "Type live in thread below…",
                        color = Color(0xFFC3C6D7),
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                    )
                }
                Surface(
                    onClick = onSendReaction,
                    shape = CircleShape,
                    color = Color(0xE61D1F27),
                    border = BorderStroke(1.dp, Color(0xFF434655)),
                ) {
                    Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) {
                        Text("❤", color = LiveRed, fontSize = 18.sp)
                    }
                }
            }
        }
    }
}

@Composable
private fun LiveTopPill(content: @Composable () -> Unit) {
    Surface(
        color = Color(0xE61D1F27),
        shape = RoundedCornerShape(999.dp),
        border = BorderStroke(1.dp, Color(0xFF434655)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            content()
        }
    }
}

@Composable
private fun LiveChip(label: String) {
    Surface(
        color = Color(0xE61D1F27),
        shape = RoundedCornerShape(999.dp),
        border = BorderStroke(1.dp, Color(0xFF434655)),
    ) {
        Text(
            label,
            color = Color(0xFFE1E2ED),
            style = MaterialTheme.typography.labelSmall,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
        )
    }
}
