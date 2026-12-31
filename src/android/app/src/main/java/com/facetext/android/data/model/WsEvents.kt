package com.facetext.android.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonPrimitive

// Mirror of src/shared/ws-events.ts + live-session.ts (Ticket 3).
// Ephemeral events (draft:update, draft:clear, reaction:live) are NEVER persisted/logged.
// Signaling payloads (SDP/ICE) are relay-only; NEVER stored or logged.

@Serializable
enum class MessageKind {
    @SerialName("text") TEXT,
    @SerialName("media") MEDIA,
}

object WsEventTypes {
    const val PRESENCE_UPDATE = "presence:update"
    const val SIGNAL_OFFER = "signal:offer"
    const val SIGNAL_ANSWER = "signal:answer"
    const val SIGNAL_ICE = "signal:ice"
    const val LIVE_INVITE = "live:invite"
    const val LIVE_ACCEPT = "live:accept"
    const val LIVE_DECLINE = "live:decline"
    const val LIVE_END = "live:end"
    const val DRAFT_UPDATE = "draft:update"
    const val DRAFT_CLEAR = "draft:clear"
    const val REACTION_LIVE = "reaction:live"
    const val REACTION_UPDATED = "reaction:updated"
    const val MESSAGE_SEND = "message:send"
    const val MESSAGE_CREATED = "message:created"

    val EPHEMERAL = setOf(DRAFT_UPDATE, DRAFT_CLEAR, REACTION_LIVE)
    val DURABLE = setOf(MESSAGE_SEND, MESSAGE_CREATED)
}

@Serializable
enum class PresenceState {
    @SerialName("online") ONLINE,
    @SerialName("offline") OFFLINE,
}

@Serializable
data class PresenceUpdateEvent(
    val type: String = WsEventTypes.PRESENCE_UPDATE,
    val conversationId: String,
    val userId: String,
    val state: PresenceState,
    val at: String,
)

@Serializable
data class SdpSignal(
    val type: String, // "offer" | "answer"
    val sdp: String,
)

@Serializable
data class IceCandidateSignal(
    val candidate: String,
    val sdpMid: String? = null,
    val sdpMLineIndex: Int? = null,
    val usernameFragment: String? = null,
)

@Serializable
data class SignalOfferEvent(
    val type: String = WsEventTypes.SIGNAL_OFFER,
    val conversationId: String,
    val sessionId: String,
    val fromUserId: String,
    val toUserId: String,
    val sdp: SdpSignal,
)

@Serializable
data class SignalAnswerEvent(
    val type: String = WsEventTypes.SIGNAL_ANSWER,
    val conversationId: String,
    val sessionId: String,
    val fromUserId: String,
    val toUserId: String,
    val sdp: SdpSignal,
)

@Serializable
data class SignalIceEvent(
    val type: String = WsEventTypes.SIGNAL_ICE,
    val conversationId: String,
    val sessionId: String,
    val fromUserId: String,
    val toUserId: String,
    val candidate: IceCandidateSignal,
)

@Serializable
data class LiveInviteEvent(
    val type: String = WsEventTypes.LIVE_INVITE,
    val conversationId: String,
    val sessionId: String,
    val fromUserId: String,
    val toUserIds: List<String>,
)

@Serializable
data class LiveAcceptEvent(
    val type: String = WsEventTypes.LIVE_ACCEPT,
    val conversationId: String,
    val sessionId: String,
    val fromUserId: String,
)

@Serializable
data class LiveDeclineEvent(
    val type: String = WsEventTypes.LIVE_DECLINE,
    val conversationId: String,
    val sessionId: String,
    val fromUserId: String,
    val reason: String? = null, // "declined" | "busy"
)

@Serializable
data class LiveEndEvent(
    val type: String = WsEventTypes.LIVE_END,
    val conversationId: String,
    val sessionId: String,
    val fromUserId: String,
    val reason: String, // LiveSessionEndReason
)

@Serializable
data class DraftUpdateEvent(
    val type: String = WsEventTypes.DRAFT_UPDATE,
    val conversationId: String,
    val sessionId: String,
    val senderId: String,
    val seq: Long,
    val text: String,
)

@Serializable
data class DraftClearEvent(
    val type: String = WsEventTypes.DRAFT_CLEAR,
    val conversationId: String,
    val sessionId: String,
    val senderId: String,
    val reason: String, // sent|deleted|disconnected|session-ended
)

@Serializable
data class ReactionLiveEvent(
    val type: String = WsEventTypes.REACTION_LIVE,
    val conversationId: String,
    val sessionId: String,
    val senderId: String,
    val reaction: String,
    val nonce: String,
)

@Serializable
data class ReactionUpdatedEvent(
    val type: String = WsEventTypes.REACTION_UPDATED,
    val conversationId: String,
    val messageId: String,
    val userId: String,
    val emoji: String? = null,
    val createdAt: String,
)

@Serializable
data class MessageSendEvent(
    val type: String = WsEventTypes.MESSAGE_SEND,
    val conversationId: String,
    val senderId: String,
    val clientMessageId: String,
    val kind: MessageKind,
    val text: String? = null,
    val mediaId: String? = null,
    val replyToMessageId: String? = null,
)

@Serializable
data class MessageCreatedPayload(
    val id: String,
    val conversationId: String,
    val senderId: String,
    val clientMessageId: String,
    val kind: MessageKind,
    val text: String? = null,
    val mediaId: String? = null,
    val replyToMessageId: String? = null,
    val createdAt: String,
)

@Serializable
data class MessageCreatedEvent(
    val type: String = WsEventTypes.MESSAGE_CREATED,
    val conversationId: String,
    val message: MessageCreatedPayload,
)

/** Minimal type-peek for inbound WS frames. Full decode is per-type. */
fun parseWsType(json: Json, raw: String): String? = runCatching {
    val obj = json.parseToJsonElement(raw) as? JsonObject ?: return null
    obj["type"]?.jsonPrimitive?.content
}.getOrNull()

/** Decodes a known WS event; returns null for unknown/malformed types. */
inline fun <reified T> decodeWsEvent(json: Json, raw: String): T =
    json.decodeFromString(raw)
