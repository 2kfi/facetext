package com.facetext.android.data.api

import com.facetext.android.data.model.AuthResponse
import com.facetext.android.data.model.ConversationDTO
import com.facetext.android.data.model.CursorPage
import com.facetext.android.data.model.LoginRequest
import com.facetext.android.data.model.MeResponse
import com.facetext.android.data.model.SignupRequest
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST

interface FaceTextApi {
    @POST("auth/login")
    suspend fun login(@Body body: LoginRequest): AuthResponse

    @POST("auth/signup")
    suspend fun signup(@Body body: SignupRequest): AuthResponse

    @GET("me")
    suspend fun me(): MeResponse

    @GET("conversations")
    suspend fun conversations(): CursorPage<ConversationDTO>
}
