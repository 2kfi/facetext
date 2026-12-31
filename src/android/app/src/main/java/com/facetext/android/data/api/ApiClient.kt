package com.facetext.android.data.api

import com.facetext.android.BuildConfig
import com.facetext.android.data.auth.TokenStore
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

object ApiClient {
    fun json(): Json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        encodeDefaults = true
    }

    fun okHttp(tokenStore: TokenStore): OkHttpClient =
        OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request().newBuilder()
                    .header("Accept", "application/json")
                tokenStore.getToken()?.let { req.header("Authorization", "Bearer $it") }
                chain.proceed(req.build())
            }
            .build()

    fun retrofit(tokenStore: TokenStore, json: Json = json()): Retrofit {
        val contentType = "application/json".toMediaType()
        return Retrofit.Builder()
            .baseUrl(BuildConfig.API_BASE_URL)
            .client(okHttp(tokenStore))
            .addConverterFactory(json.asConverterFactory(contentType))
            .build()
    }

    fun api(tokenStore: TokenStore, json: Json = json()): FaceTextApi =
        retrofit(tokenStore, json).create(FaceTextApi::class.java)
}
