package com.facetext.android.data.thread

import android.content.Context

enum class ThreadThemeId(val label: String) {
    MINT("Mint"),
    OCEAN("Ocean"),
    SUNSET("Sunset"),
    LAVENDER("Lavender"),
    ROSE("Rose"),
    GRAPHITE("Graphite"),
}

/**
 * Local per-conversation thread theme preference.
 * Uses plain SharedPreferences (non-sensitive UI preference; no new deps).
 */
class ThreadThemeStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun get(conversationId: String): ThreadThemeId {
        val raw = prefs.getString(key(conversationId), null) ?: return ThreadThemeId.MINT
        return ThreadThemeId.entries.firstOrNull { it.name == raw } ?: ThreadThemeId.MINT
    }

    fun set(conversationId: String, theme: ThreadThemeId) {
        prefs.edit().putString(key(conversationId), theme.name).apply()
    }

    private fun key(conversationId: String): String = "thread_theme_$conversationId"

    private companion object {
        const val PREFS_NAME = "facetext_thread_prefs"
    }
}
