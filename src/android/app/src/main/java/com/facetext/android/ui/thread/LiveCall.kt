package com.facetext.android.ui.thread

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
