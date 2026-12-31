package com.facetext.android.contract

import com.facetext.android.data.model.AuthResponse
import com.facetext.android.data.model.ConversationDTO
import com.facetext.android.data.model.CreateDmRequest
import com.facetext.android.data.model.CreateNoteRequest
import com.facetext.android.data.model.CursorPage
import com.facetext.android.data.model.DraftClearEvent
import com.facetext.android.data.model.DraftUpdateEvent
import com.facetext.android.data.model.ErrorEnvelope
import com.facetext.android.data.model.LiveAcceptEvent
import com.facetext.android.data.model.LiveDeclineEvent
import com.facetext.android.data.model.LiveEndEvent
import com.facetext.android.data.model.LiveInviteEvent
import com.facetext.android.data.model.MediaDTO
import com.facetext.android.data.model.MemberDTO
import com.facetext.android.data.model.MessageCreatedEvent
import com.facetext.android.data.model.MessageDTO
import com.facetext.android.data.model.MessageSendEvent
import com.facetext.android.data.model.NoteDTO
import com.facetext.android.data.model.PresenceUpdateEvent
import com.facetext.android.data.model.ReactionDTO
import com.facetext.android.data.model.ReactionLiveEvent
import com.facetext.android.data.model.RtcConfig
import com.facetext.android.data.model.SendMessageRequest
import com.facetext.android.data.model.SetReactionRequest
import com.facetext.android.data.model.SignalAnswerEvent
import com.facetext.android.data.model.SignalIceEvent
import com.facetext.android.data.model.SignalOfferEvent
import com.facetext.android.data.model.UserDTO
import com.facetext.android.data.model.WsEventTypes
import com.facetext.android.data.model.parseWsType
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ContractFixturesTest {
    private val json = Json { ignoreUnknownKeys = false; explicitNulls = false }

    // --- real API fixtures copied from src/shared/__fixtures__/api/*.json ---

    @Test
    fun userDto_matchesRealFixture() {
        val dto = json.decodeFromString<UserDTO>(
            """{"id":"11111111-1111-4111-8111-111111111111","username":"alice","avatarUrl":"https://cdn.example.com/avatars/alice.png","createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-31T09:30:00Z"}"""
        )
        assertEquals("alice", dto.username)
        assertEquals("https://cdn.example.com/avatars/alice.png", dto.avatarUrl)
        assertEquals("2026-12-31T09:30:00Z", dto.updatedAt)
    }

    @Test
    fun conversationDto_matchesRealFixture() {
        val dto = json.decodeFromString<ConversationDTO>(
            """{"id":"22222222-2222-4222-8222-222222222222","kind":"group","title":"Weekend plans","createdAt":"2026-12-20T08:00:00.000Z","updatedAt":"2026-12-31T12:00:00.000Z","lastMessageAt":"2026-12-31T12:00:00.000Z"}"""
        )
        assertEquals("group", dto.kind.name.lowercase())
        assertEquals("Weekend plans", dto.title)
        assertEquals("2026-12-31T12:00:00.000Z", dto.lastMessageAt)
    }

    @Test
    fun memberDto_matchesRealFixture() {
        val dto = json.decodeFromString<MemberDTO>(
            """{"conversationId":"22222222-2222-4222-8222-222222222222","userId":"11111111-1111-4111-8111-111111111111","nicknameOverride":"Ali","lastReadAt":"2026-12-31T11:59:00.000Z","joinedAt":"2026-12-20T08:05:00.000Z"}"""
        )
        assertEquals("Ali", dto.nicknameOverride)
        assertEquals("2026-12-20T08:05:00.000Z", dto.joinedAt)
    }

    @Test
    fun messageDto_matchesRealFixture() {
        val dto = json.decodeFromString<MessageDTO>(
            """{"id":"33333333-3333-4333-8333-333333333333","conversationId":"22222222-2222-4222-8222-222222222222","senderId":"11111111-1111-4111-8111-111111111111","clientMessageId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","body":"hey there","mediaId":null,"replyToMessageId":null,"createdAt":"2026-12-31T12:00:00.000Z"}"""
        )
        assertEquals("hey there", dto.body)
        assertNull(dto.mediaId)
    }

    @Test
    fun noteDto_matchesRealFixture() {
        val dto = json.decodeFromString<NoteDTO>(
            """{"id":"44444444-4444-4444-8444-444444444444","userId":"11111111-1111-4111-8111-111111111111","text":"Out for a walk","createdAt":"2026-12-31T09:00:00.000Z","expiresAt":"2027-01-01T09:00:00.000Z"}"""
        )
        assertEquals("Out for a walk", dto.text)
        assertEquals("2027-01-01T09:00:00.000Z", dto.expiresAt)
    }

    @Test
    fun reactionDto_matchesRealFixture() {
        val dto = json.decodeFromString<ReactionDTO>(
            """{"messageId":"33333333-3333-4333-8333-333333333333","userId":"11111111-1111-4111-8111-111111111111","emoji":"❤","createdAt":"2026-12-31T12:01:00.000Z"}"""
        )
        assertEquals("❤", dto.emoji)
        assertEquals("33333333-3333-4333-8333-333333333333", dto.messageId)
    }

    @Test
    fun mediaDto_matchesRealFixture() {
        val dto = json.decodeFromString<MediaDTO>(
            """{"id":"55555555-5555-4555-8555-555555555555","ownerId":"11111111-1111-4111-8111-111111111111","kind":"photo","status":"ready","mimeType":"image/jpeg","sizeBytes":245760,"originalName":"beach.jpg","createdAt":"2026-12-31T11:58:00.000Z"}"""
        )
        assertEquals("photo", dto.kind.name.lowercase())
        assertEquals("beach.jpg", dto.originalName)
        assertEquals(245760L, dto.sizeBytes)
    }

    @Test
    fun errorEnvelope_matchesRealFixture_flatShape() {
        val err = json.decodeFromString<ErrorEnvelope>(
            """{"code":"validation_error","message":"Invalid request","fieldErrors":{"username":["Username is required"],"password":["Must be at least 8 characters"]}}"""
        )
        assertEquals("validation_error", err.code)
        assertEquals("Username is required", err.fieldErrors?.get("username")?.first())
    }

    @Test
    fun cursorPage_matchesRealFixture() {
        val page = json.decodeFromString<CursorPage<MessageDTO>>(
            """{"items":[{"id":"33333333-3333-4333-8333-333333333333","conversationId":"22222222-2222-4222-8222-222222222222","senderId":"11111111-1111-4111-8111-111111111111","clientMessageId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","body":"hey there","mediaId":null,"replyToMessageId":null,"createdAt":"2026-12-31T12:00:00.000Z"}],"nextCursor":"33333333-3333-4333-8333-333333333333"}"""
        )
        assertEquals(1, page.items.size)
        assertEquals("hey there", page.items[0].body)
        assertEquals("33333333-3333-4333-8333-333333333333", page.nextCursor)
    }

    @Test
    fun requestShapes_matchRealFixtures() {
        json.decodeFromString<CreateDmRequest>(
            """{"kind":"dm","participantUserId":"66666666-6666-4666-8666-666666666666"}"""
        )
        json.decodeFromString<SendMessageRequest>(
            """{"conversationId":"22222222-2222-4222-8222-222222222222","clientMessageId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","body":"hello","mediaId":null,"replyToMessageId":null}"""
        )
        json.decodeFromString<CreateNoteRequest>("""{"text":"Coffee break"}""")
        val set = json.decodeFromString<SetReactionRequest>("""{"emoji":"🔥"}""")
        assertEquals("🔥", set.emoji)
    }

    @Test
    fun authResponse_matchesSharedShape() {
        // No JSON fixture file in shared; shape per src/shared/api.ts AuthResponse.
        val auth = json.decodeFromString<AuthResponse>(
            """{"user":{"id":"11111111-1111-4111-8111-111111111111","username":"alice","avatarUrl":null,"createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-31T09:30:00Z"},"token":"opaque-session-token","expiresAt":"2027-01-31T12:00:00.000Z"}"""
        )
        assertEquals("alice", auth.user.username)
        assertEquals("opaque-session-token", auth.token)
        assertEquals("2027-01-31T12:00:00.000Z", auth.expiresAt)
    }

    // --- real WS/RTC fixtures copied from src/shared/__fixtures__/ws/*.ts ---

    @Test
    fun rtcConfig_matchesRealFixture() {
        val cfg = json.decodeFromString<RtcConfig>(
            """{"iceServers":[{"urls":["stun:turn.example.com:3478"]},{"urls":["turn:turn.example.com:3478?transport=udp","turns:turn.example.com:5349?transport=tcp"],"username":"1704067200:user-aaaaaaaa","credential":"example-hmac-credential"}],"ttlSeconds":3600}"""
        )
        assertEquals(2, cfg.iceServers.size)
        assertEquals("stun:turn.example.com:3478", cfg.iceServers[0].urls[0])
        assertEquals("1704067200:user-aaaaaaaa", cfg.iceServers[1].username)
    }

    @Test
    fun wsEvents_matchRealFixtures() {
        val presence = """{"type":"presence:update","conversationId":"11111111-1111-4111-8111-111111111111","userId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","state":"online","at":"2026-12-31T12:00:00.000Z"}"""
        assertEquals(WsEventTypes.PRESENCE_UPDATE, parseWsType(json, presence))
        val p = json.decodeFromString<PresenceUpdateEvent>(presence)
        assertEquals("online", p.state.name.lowercase())

        val offer = """{"type":"signal:offer","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","fromUserId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","toUserId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","sdp":{"type":"offer","sdp":"v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n"}}"""
        assertEquals("offer", json.decodeFromString<SignalOfferEvent>(offer).sdp.type)

        val answer = """{"type":"signal:answer","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","fromUserId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","toUserId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","sdp":{"type":"answer","sdp":"v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n"}}"""
        json.decodeFromString<SignalAnswerEvent>(answer)

        val ice = """{"type":"signal:ice","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","fromUserId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","toUserId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","candidate":{"candidate":"candidate:1 1 udp 2130706431 203.0.113.20 54321 typ srflx","sdpMid":"0","sdpMLineIndex":0,"usernameFragment":"ufrag"}}"""
        assertEquals(0, json.decodeFromString<SignalIceEvent>(ice).candidate.sdpMLineIndex)

        val invite = """{"type":"live:invite","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","fromUserId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","toUserIds":["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]}"""
        assertEquals(listOf("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"), json.decodeFromString<LiveInviteEvent>(invite).toUserIds)

        json.decodeFromString<LiveAcceptEvent>("""{"type":"live:accept","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","fromUserId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}""")
        assertEquals("busy", json.decodeFromString<LiveDeclineEvent>("""{"type":"live:decline","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","fromUserId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","reason":"busy"}""").reason)
        assertEquals("ended-by-user", json.decodeFromString<LiveEndEvent>("""{"type":"live:end","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","fromUserId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","reason":"ended-by-user"}""").reason)

        val draft = """{"type":"draft:update","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","senderId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","seq":3,"text":"hey, are you fre"}"""
        assertEquals(3L, json.decodeFromString<DraftUpdateEvent>(draft).seq)
        assertEquals("sent", json.decodeFromString<DraftClearEvent>("""{"type":"draft:clear","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","senderId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","reason":"sent"}""").reason)

        val react = """{"type":"reaction:live","conversationId":"11111111-1111-4111-8111-111111111111","sessionId":"22222222-2222-4222-8222-222222222222","senderId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","reaction":"❤","nonce":"cccccccc-cccc-4ccc-8ccc-cccccccccccc"}"""
        assertEquals("❤", json.decodeFromString<ReactionLiveEvent>(react).reaction)

        val send = """{"type":"message:send","conversationId":"11111111-1111-4111-8111-111111111111","senderId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","clientMessageId":"dddddddd-dddd-4ddd-8ddd-dddddddddddd","kind":"text","text":"hello"}"""
        assertEquals("hello", json.decodeFromString<MessageSendEvent>(send).text)

        val created = """{"type":"message:created","conversationId":"11111111-1111-4111-8111-111111111111","message":{"id":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","conversationId":"11111111-1111-4111-8111-111111111111","senderId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","clientMessageId":"dddddddd-dddd-4ddd-8ddd-dddddddddddd","kind":"text","text":"hello","createdAt":"2026-12-31T12:00:01.000Z"}}"""
        val msg = json.decodeFromString<MessageCreatedEvent>(created)
        assertEquals("hello", msg.message.text)
        assertEquals("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", msg.message.id)
    }
}
