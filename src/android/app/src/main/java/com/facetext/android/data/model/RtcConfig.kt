package com.facetext.android.data.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

// Mirror of src/shared/rtc-config.ts (Ticket 3/9). Short-lived TURN credentials; never hardcode.

@Serializable
data class IceServerConfig(
    @Serializable(with = StringOrStringListSerializer::class)
    val urls: List<String>,
    val username: String? = null,
    val credential: String? = null,
)

@Serializable
data class RtcConfig(
    val iceServers: List<IceServerConfig>,
    val ttlSeconds: Int,
)

/** TS allows `string | readonly string[]`; accept both. */
object StringOrStringListSerializer : KSerializer<List<String>> {
    private val delegate = ListSerializer(String.serializer())
    override val descriptor: SerialDescriptor = delegate.descriptor

    override fun serialize(encoder: Encoder, value: List<String>) {
        encoder.encodeSerializableValue(delegate, value)
    }

    override fun deserialize(decoder: Decoder): List<String> {
        val jsonDecoder = decoder as? JsonDecoder
            ?: return decoder.decodeSerializableValue(delegate)
        return when (val el = jsonDecoder.decodeJsonElement()) {
            is JsonPrimitive -> listOfNotNull(el.contentOrNull)
            is JsonArray -> el.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
            else -> emptyList()
        }
    }
}
