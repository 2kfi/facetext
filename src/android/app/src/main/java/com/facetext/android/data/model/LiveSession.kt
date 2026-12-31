package com.facetext.android.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// Mirror of src/shared/live-session.ts (Ticket 3).

const val LIVE_SESSION_MAX_PARTICIPANTS = 6

@Serializable
enum class LiveSessionState {
    @SerialName("idle") IDLE,
    @SerialName("offered") OFFERED,
    @SerialName("connecting") CONNECTING,
    @SerialName("live") LIVE,
    @SerialName("reconnecting") RECONNECTING,
    @SerialName("ended") ENDED,
}

@Serializable
enum class LiveSessionEndReason {
    @SerialName("declined") DECLINED,
    @SerialName("cancelled") CANCELLED,
    @SerialName("ended-by-user") ENDED_BY_USER,
    @SerialName("disconnected") DISCONNECTED,
    @SerialName("timeout") TIMEOUT,
    @SerialName("error") ERROR,
}

@Serializable
data class LiveSessionRef(
    val conversationId: String,
    val sessionId: String,
)
