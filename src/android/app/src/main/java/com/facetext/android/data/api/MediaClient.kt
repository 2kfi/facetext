package com.facetext.android.data.api

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import com.facetext.android.BuildConfig
import com.facetext.android.data.auth.TokenStore
import com.facetext.android.data.model.MediaKind
import java.io.File
import java.io.IOException
import java.util.Locale
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source

data class PickedMedia(
    val uri: Uri,
    val mimeType: String,
    val sizeBytes: Long,
    val displayName: String,
    val kind: MediaKind,
)

data class DownloadedMedia(
    val file: File,
    val mimeType: String,
)

/**
 * Small media helper (no new deps). Upload/download use a plain OkHttp client and
 * add bearer auth only for our API origin so presigned S3 URLs never receive it.
 */
class MediaClient(
    context: Context,
    private val tokenStore: TokenStore,
) {
    private val appContext = context.applicationContext
    private val http: OkHttpClient = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .build()
    private val apiOrigin: String = BuildConfig.API_BASE_URL.trimEnd('/')

    fun readPickedMedia(uri: Uri): PickedMedia {
        val resolver = appContext.contentResolver
        val mime = normalizeMime(resolver.getType(uri) ?: guessMimeFromUri(resolver, uri))
        val kind = kindForMime(mime) ?: throw IllegalArgumentException("Unsupported file type.")
        val (name, size) = queryMeta(resolver, uri)
        if (size <= 0L) throw IllegalArgumentException("Could not read file size.")
        return PickedMedia(uri = uri, mimeType = mime, sizeBytes = size, displayName = name, kind = kind)
    }

    fun upload(uploadUrl: String, headers: Map<String, String>?, mimeType: String, uri: Uri, sizeBytes: Long) {
        val builder = Request.Builder().url(uploadUrl)
        headers?.forEach { (k, v) -> builder.header(k, v) }
        if (isApiOrigin(uploadUrl)) {
            tokenStore.getToken()?.let { builder.header("Authorization", "Bearer $it") }
        }
        val body = object : RequestBody() {
            override fun contentType() = mimeType.toMediaType()
            override fun contentLength(): Long = sizeBytes
            override fun writeTo(sink: BufferedSink) {
                appContext.contentResolver.openInputStream(uri)?.use { input ->
                    sink.writeAll(input.source())
                } ?: throw IOException("Could not read selected file.")
            }
        }
        builder.put(body)
        http.newCall(builder.build()).execute().use { res ->
            if (!res.isSuccessful) throw IOException("Upload failed (${res.code}).")
        }
    }

    fun downloadToCache(mediaId: String): DownloadedMedia {
        val dir = File(appContext.cacheDir, "media").apply { mkdirs() }
        val existing = dir.listFiles()?.firstOrNull { it.name.startsWith("$mediaId.") && it.isFile }
        if (existing != null) {
            val mime = guessMimeFromName(existing.name) ?: "application/octet-stream"
            return DownloadedMedia(existing, mime)
        }

        val initialUrl = "$apiOrigin/media/$mediaId/download"
        val result = fetchBytesFollowingRedirect(initialUrl)
        val ext = extForMime(result.mimeType)
        val tmp = File(dir, "$mediaId.tmp")
        val out = File(dir, "$mediaId.$ext")
        tmp.writeBytes(result.bytes)
        if (!tmp.renameTo(out)) {
            // rename can fail across mounts; copy fallback
            tmp.copyTo(out, overwrite = true)
            tmp.delete()
        }
        return DownloadedMedia(out, result.mimeType)
    }

    private data class BytesResult(val bytes: ByteArray, val mimeType: String)

    private fun fetchBytesFollowingRedirect(url: String): BytesResult {
        var current = url
        var auth = tokenStore.getToken()
        repeat(3) {
            val req = Request.Builder().url(current).get().apply {
                if (isApiOrigin(current) && auth != null) header("Authorization", "Bearer $auth")
            }.build()
            http.newCall(req).execute().use { res ->
                if (res.code in 300..399) {
                    val loc = res.header("Location") ?: throw IOException("Missing redirect.")
                    // Do not forward bearer to a different origin (e.g. S3 presigned URL).
                    if (!isApiOrigin(loc)) auth = null
                    current = loc
                    return@repeat
                }
                if (!res.isSuccessful) throw IOException("Download failed (${res.code}).")
                val body = res.body?.bytes() ?: throw IOException("Empty download.")
                val mime = normalizeMime(res.header("Content-Type")?.substringBefore(';') ?: "application/octet-stream")
                return BytesResult(body, mime)
            }
        }
        throw IOException("Too many redirects.")
    }

    private fun isApiOrigin(url: String): Boolean = url.startsWith(apiOrigin)

    private fun queryMeta(resolver: ContentResolver, uri: Uri): Pair<String, Long> {
        var name = "attachment"
        var size = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val sizeIdx = c.getColumnIndex(OpenableColumns.SIZE)
            if (c.moveToFirst()) {
                if (nameIdx >= 0) name = c.getString(nameIdx) ?: name
                if (sizeIdx >= 0 && !c.isNull(sizeIdx)) size = c.getLong(sizeIdx)
            }
        }
        if (size <= 0L) {
            // Fallback: read stream length (small enough files; size caps enforced server-side too).
            resolver.openInputStream(uri)?.use { input ->
                var total = 0L
                val buf = ByteArray(DEFAULT_BUFFER_SIZE)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    total += n
                    if (total > MAX_CLIENT_READ_BYTES) break
                }
                size = total
            }
        }
        return name to size
    }

    companion object {
        private const val MAX_CLIENT_READ_BYTES: Long = 210L * 1024L * 1024L

        fun normalizeMime(mime: String): String = mime.trim().lowercase(Locale.US).ifBlank { "application/octet-stream" }

        fun kindForMime(mime: String): MediaKind? = when (normalizeMime(mime)) {
            "image/jpeg", "image/png", "image/webp" -> MediaKind.PHOTO
            "video/mp4", "video/webm", "video/quicktime" -> MediaKind.VIDEO
            "audio/mpeg", "audio/mp4", "audio/aac", "audio/ogg", "audio/wav", "audio/x-wav", "audio/webm" -> MediaKind.VOICE
            else -> null
        }

        fun extForMime(mime: String): String = when (normalizeMime(mime)) {
            "image/jpeg" -> "jpg"
            "image/png" -> "png"
            "image/webp" -> "webp"
            "video/mp4" -> "mp4"
            "video/webm" -> "webm"
            "video/quicktime" -> "mov"
            "audio/mpeg" -> "mp3"
            "audio/mp4" -> "m4a"
            "audio/aac" -> "aac"
            "audio/ogg" -> "ogg"
            "audio/wav", "audio/x-wav" -> "wav"
            "audio/webm" -> "webm"
            else -> MimeTypeMap.getSingleton().getExtensionFromMimeType(normalizeMime(mime)) ?: "bin"
        }

        fun guessMimeFromName(name: String): String? {
            val ext = name.substringAfterLast('.', "").lowercase(Locale.US)
            if (ext.isBlank()) return null
            return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)?.let(::normalizeMime)
        }

        private fun guessMimeFromUri(resolver: ContentResolver, uri: Uri): String {
            val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (c.moveToFirst() && idx >= 0) c.getString(idx) else null
            }
            return guessMimeFromName(name ?: "") ?: "application/octet-stream"
        }
    }
}
