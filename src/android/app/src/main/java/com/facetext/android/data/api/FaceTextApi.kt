package com.facetext.android.data.api

import com.facetext.android.data.model.AuthResponse
import com.facetext.android.data.model.CompleteMediaResponse
import com.facetext.android.data.model.ConversationListResponse
import com.facetext.android.data.model.ConversationResponse
import com.facetext.android.data.model.CreateDmRequest
import com.facetext.android.data.model.CreateGroupRequest
import com.facetext.android.data.model.CreateMediaIntentRequest
import com.facetext.android.data.model.CreateMediaIntentResponse
import com.facetext.android.data.model.CreateNoteRequest
import com.facetext.android.data.model.CursorPage
import com.facetext.android.data.model.LoginRequest
import com.facetext.android.data.model.MarkReadRequest
import com.facetext.android.data.model.MeResponse
import com.facetext.android.data.model.MembersResponse
import com.facetext.android.data.model.MessageDTO
import com.facetext.android.data.model.NoteResponse
import com.facetext.android.data.model.ReactionResponse
import com.facetext.android.data.model.ReactionsResponse
import com.facetext.android.data.model.SendMessageRequest
import com.facetext.android.data.model.SetReactionRequest
import com.facetext.android.data.model.SignupRequest
import com.facetext.android.data.model.UserResponse
import com.facetext.android.data.model.UsersResponse
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

interface FaceTextApi {
    @POST("auth/login")
    suspend fun login(@Body body: LoginRequest): AuthResponse

    @POST("auth/signup")
    suspend fun signup(@Body body: SignupRequest): AuthResponse

    @GET("me")
    suspend fun me(): MeResponse

    @GET("conversations")
    suspend fun conversations(): ConversationListResponse

    @GET("conversations/{id}/members")
    suspend fun conversationMembers(@Path("id") conversationId: String): MembersResponse

    @GET("users/{id}")
    suspend fun user(@Path("id") userId: String): UserResponse

    @GET("users/search")
    suspend fun searchUsers(@Query("username") username: String): UsersResponse

    @POST("conversations")
    suspend fun createDm(@Body body: CreateDmRequest): ConversationResponse

    @POST("conversations")
    suspend fun createGroup(@Body body: CreateGroupRequest): ConversationResponse

    @POST("notes")
    suspend fun createNote(@Body body: CreateNoteRequest): NoteResponse

    @GET("notes/me")
    suspend fun myNote(): NoteResponse

    @GET("notes/user/{id}")
    suspend fun userNote(@Path("id") userId: String): NoteResponse

    @DELETE("notes/{id}")
    suspend fun deleteNote(@Path("id") noteId: String): Response<Unit>

    @GET("conversations/{id}/messages")
    suspend fun conversationMessages(
        @Path("id") conversationId: String,
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int? = null,
    ): CursorPage<MessageDTO>

    @POST("messages")
    suspend fun sendMessage(@Body body: SendMessageRequest): MessageDTO

    @POST("conversations/{id}/read")
    suspend fun markConversationRead(
        @Path("id") conversationId: String,
        @Body body: MarkReadRequest = MarkReadRequest(),
    ): Response<Unit>

    @POST("media/intents")
    suspend fun createMediaIntent(@Body body: CreateMediaIntentRequest): CreateMediaIntentResponse

    @POST("media/{id}/complete")
    suspend fun completeMedia(@Path("id") mediaId: String): CompleteMediaResponse

    @GET("conversations/{id}/reactions")
    suspend fun conversationReactions(@Path("id") conversationId: String): ReactionsResponse

    @POST("messages/{id}/reactions")
    suspend fun setReaction(
        @Path("id") messageId: String,
        @Body body: SetReactionRequest,
    ): ReactionResponse

    @DELETE("messages/{id}/reactions")
    suspend fun clearReaction(@Path("id") messageId: String): Response<Unit>

    @GET("rtc/config")
    suspend fun rtcConfig(): com.facetext.android.data.model.RtcConfig
}
