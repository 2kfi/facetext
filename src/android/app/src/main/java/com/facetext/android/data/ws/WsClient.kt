package com.facetext.android.data.ws

import com.facetext.android.BuildConfig
import com.facetext.android.data.auth.TokenStore
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * Minimal WS client stub (Ticket 16). Real event routing lands in later tickets.
 * Connects to env-configurable WS_BASE_URL with bearer token; no payload logging.
 */
class WsClient(
    private val tokenStore: TokenStore,
    private val okHttp: OkHttpClient = OkHttpClient(),
    private val baseUrl: String = BuildConfig.WS_BASE_URL,
) {
    interface Listener {
        fun onOpen() {}
        fun onMessage(text: String) {}
        fun onClosed() {}
        fun onFailure(t: Throwable) {}
    }

    @Volatile
    private var socket: WebSocket? = null

    fun connect(listener: Listener) {
        close()
        val token = tokenStore.getToken()
        val req = Request.Builder()
            .url(baseUrl)
            .apply { if (token != null) header("Authorization", "Bearer $token") }
            .build()
        socket = okHttp.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                listener.onOpen()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                // Do not log text: signaling/draft payloads are relay-only and must not be logged.
                listener.onMessage(text)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                listener.onClosed()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                listener.onFailure(t)
            }
        })
    }

    fun send(text: String): Boolean = socket?.send(text) ?: false

    fun close() {
        socket?.close(1000, "client_close")
        socket = null
    }
}
