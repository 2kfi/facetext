package com.facetext.android.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// Mirror of src/shared/api.ts (Ticket 2). Keep field names/types aligned exactly.

@Serializable
data class ErrorEnvelope(
    val code: String,
    val message: String,
    val fieldErrors: Map<String, List<String>>? = null,
)

@Serializable
data class UserDTO(
    val id: String,
    val username: String,
    val avatarUrl: String? = null,
    val createdAt: String,
    val updatedAt: String,
)

@Serializable
enum class ConversationKind {
    @SerialName("dm") DM,
    @SerialName("group") GROUP,
}

@Serializable
data class ConversationDTO(
    val id: String,
    val kind: ConversationKind,
    val title: String? = null,
    val createdAt: String,
    val updatedAt: String,
    val lastMessageAt: String? = null,
)

@Serializable
data class MemberDTO(
    val conversationId: String,
    val userId: String,
    val nicknameOverride: String? = null,
    val lastReadAt: String? = null,
    val joinedAt: String,
)

@Serializable
enum class MediaKind {
    @SerialName("photo") PHOTO,
    @SerialName("video") VIDEO,
    @SerialName("voice") VOICE,
}

@Serializable
enum class MediaStatus {
    @SerialName("pending") PENDING,
    @SerialName("ready") READY,
    @SerialName("deleted") DELETED,
}

@Serializable
data class MediaDTO(
    val id: String,
    val ownerId: String,
    val kind: MediaKind,
    val status: MediaStatus,
    val mimeType: String,
    val sizeBytes: Long,
    val originalName: String? = null,
    val createdAt: String,
)

@Serializable
data class MessageDTO(
    val id: String,
    val conversationId: String,
    val senderId: String,
    val clientMessageId: String,
    val body: String? = null,
    val mediaId: String? = null,
    val replyToMessageId: String? = null,
    val createdAt: String,
)

@Serializable
data class NoteDTO(
    val id: String,
    val userId: String,
    val text: String,
    val createdAt: String,
    val expiresAt: String,
)

@Serializable
data class ReactionDTO(
    val messageId: String,
    val userId: String,
    val emoji: String,
    val createdAt: String,
)

// --- request/response types ---

@Serializable
data class SignupRequest(
    val username: String,
    val password: String,
)

@Serializable
data class LoginRequest(
    val username: String,
    val password: String,
)

@Serializable
data class AuthResponse(
    val user: UserDTO,
    val token: String,
    val expiresAt: String,
)

@Serializable
data class UpdateMeRequest(
    val avatarMediaId: String? = null,
    val displayName: String? = null,
)

@Serializable
data class MeResponse(
    val user: UserDTO,
)

@Serializable
data class CreateDmRequest(
    val kind: String = "dm",
    val participantUserId: String,
)

@Serializable
data class CreateGroupRequest(
    val kind: String = "group",
    val title: String,
    val participantUserIds: List<String>,
)

@Serializable
data class SendMessageRequest(
    val conversationId: String,
    val clientMessageId: String,
    val body: String? = null,
    val mediaId: String? = null,
    val replyToMessageId: String? = null,
)

@Serializable
data class CreateNoteRequest(
    val text: String,
)

@Serializable
data class SetReactionRequest(
    val emoji: String,
)

@Serializable
data class ReactionResponse(
    val reaction: ReactionDTO,
)

@Serializable
data class ReactionsResponse(
    val items: List<ReactionDTO>,
)

@Serializable
data class MarkReadRequest(
    val lastReadAt: String? = null,
)

@Serializable
data class CursorPage<T>(
    val items: List<T>,
    val nextCursor: String? = null,
)

// --- response wrappers (server shapes) ---

@Serializable
data class ConversationListResponse(val items: List<ConversationDTO>)

@Serializable
data class ConversationResponse(val conversation: ConversationDTO)

@Serializable
data class MembersResponse(val items: List<MemberDTO>)

@Serializable
data class UserResponse(val user: UserDTO)

@Serializable
data class UsersResponse(val items: List<UserDTO>)

@Serializable
data class NoteResponse(val note: NoteDTO? = null)

@Serializable
data class CreateMediaIntentRequest(
    val kind: MediaKind,
    val mimeType: String,
    val sizeBytes: Long,
    val conversationId: String? = null,
)

@Serializable
data class MediaUploadInfo(
    val url: String,
    val method: String,
    val headers: Map<String, String>? = null,
    val expiresAt: String,
)

@Serializable
data class CreateMediaIntentResponse(
    val media: MediaDTO,
    val upload: MediaUploadInfo,
)

@Serializable
data class CompleteMediaResponse(
    val media: MediaDTO,
)
