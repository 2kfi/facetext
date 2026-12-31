import type {
  DraftClearEvent,
  DraftUpdateEvent,
  LiveAcceptEvent,
  LiveDeclineEvent,
  LiveEndEvent,
  LiveInviteEvent,
  MessageCreatedEvent,
  MessageSendEvent,
  PresenceUpdateEvent,
  ReactionLiveEvent,
  SignalAnswerEvent,
  SignalIceEvent,
  SignalOfferEvent,
  WsEvent,
} from "../../ws-events.ts";

export const presenceUpdateFixture: PresenceUpdateEvent = {
  type: "presence:update",
  conversationId: "11111111-1111-4111-8111-111111111111",
  userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  state: "online",
  at: "2026-12-31T12:00:00.000Z",
};

export const signalOfferFixture: SignalOfferEvent = {
  type: "signal:offer",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  fromUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  toUserId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  sdp: { type: "offer", sdp: "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" },
};

export const signalAnswerFixture: SignalAnswerEvent = {
  type: "signal:answer",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  fromUserId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  toUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  sdp: { type: "answer", sdp: "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" },
};

export const signalIceFixture: SignalIceEvent = {
  type: "signal:ice",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  fromUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  toUserId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  candidate: {
    candidate: "candidate:1 1 udp 2130706431 203.0.113.20 54321 typ srflx",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: "ufrag",
  },
};

export const liveInviteFixture: LiveInviteEvent = {
  type: "live:invite",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  fromUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  toUserIds: ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"],
};

export const liveAcceptFixture: LiveAcceptEvent = {
  type: "live:accept",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  fromUserId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};

export const liveDeclineFixture: LiveDeclineEvent = {
  type: "live:decline",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  fromUserId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  reason: "busy",
};

export const liveEndFixture: LiveEndEvent = {
  type: "live:end",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  fromUserId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  reason: "ended-by-user",
};

export const draftUpdateFixture: DraftUpdateEvent = {
  type: "draft:update",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  senderId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  seq: 3,
  text: "hey, are you fre",
};

export const draftClearFixture: DraftClearEvent = {
  type: "draft:clear",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  senderId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  reason: "sent",
};

export const reactionLiveFixture: ReactionLiveEvent = {
  type: "reaction:live",
  conversationId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  senderId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  reaction: "❤",
  nonce: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
};

export const messageSendFixture: MessageSendEvent = {
  type: "message:send",
  conversationId: "11111111-1111-4111-8111-111111111111",
  senderId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  clientMessageId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  kind: "text",
  text: "hello",
};

export const messageCreatedFixture: MessageCreatedEvent = {
  type: "message:created",
  conversationId: "11111111-1111-4111-8111-111111111111",
  message: {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    conversationId: "11111111-1111-4111-8111-111111111111",
    senderId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    clientMessageId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    kind: "text",
    text: "hello",
    createdAt: "2026-12-31T12:00:01.000Z",
  },
};

/** Every union member, in one place for type coverage. */
export const allWsEventFixtures: readonly WsEvent[] = [
  presenceUpdateFixture,
  signalOfferFixture,
  signalAnswerFixture,
  signalIceFixture,
  liveInviteFixture,
  liveAcceptFixture,
  liveDeclineFixture,
  liveEndFixture,
  draftUpdateFixture,
  draftClearFixture,
  reactionLiveFixture,
  messageSendFixture,
  messageCreatedFixture,
];
