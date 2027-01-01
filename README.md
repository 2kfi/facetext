# FaceText

**FaceTime energy. Texting speed.**

FaceText is a DM app (Web + Android + Node server) that feels like Instagram DMs — but when a conversation gets real, you hit **Live** and the chat drops onto live video. Your friend’s camera fills the screen, yours floats in a PiP, and messages/drafts float over the call. **Video-only by design** (no mic, no audio tracks).

## What it is

- **A messenger:** sign up, find people by username, start DMs/groups, send text/photos/video/voice files, react, reply.
- **A live overlay chat:** start a live session inside a thread — WebRTC video + real-time drafts/reactions over the call.
- **Self-hostable:** one server hosts the API + Web UI, with Docker support.

## Preview

| Web | Android |
|---|---|
| ![FaceText web UI](docs/screenshots/web.png) | ![FaceText Android](docs/screenshots/android.png) |

> GitHub Actions refreshes both screenshots after relevant pushes to `main` and published non-prerelease releases. You can also run **CD Screenshots** manually from the Actions tab. Pre-releases are ignored.

## What’s in v1

- **Auth:** username/password, opaque bearer tokens (hashed server-side).
- **DMs + groups:** inbox, conversation list, members, Notes row.
- **Persistent chat:** idempotent sends (`clientMessageId`), history cursor, read markers, replies.
- **Live mode (video-only):** WebRTC signaling over WS, TURN/STUN config endpoint (`/rtc/config`), mesh <= 6 participants (server cap).
- **Ephemeral while live:** drafts + live reactions (DataChannel-first on web, WS fallback) — **never persisted, never logged**.
- **Media:** photo/video/voice-file upload + download (local fs dev / S3-compatible prod).
- **Reactions & themes:** persistent message reactions + per-conversation themes.
- **Android:** Kotlin/Compose app (inbox/thread/media/reactions/live protocol UI). Video-only invariant: no `RECORD_AUDIO`.

## Run it (Docker, easiest)

```bash
docker compose up --build
# open http://localhost:3000
```

Single image serves **Web UI + API + WS** on one port. Data persists in a Docker volume. See [`docker-compose.yml`](docker-compose.yml) / [`Dockerfile`](Dockerfile).

## Run it (dev)

### 1) Prereqs
- Node.js 22+
- npm
- (optional) Docker for Postgres/Coturn
- (Android) JDK 17 + Android SDK

### 2) Server
```bash
cd src/server
npm install
DB_PATH=./facetext.dev.sqlite PORT=3000 node --experimental-strip-types src/index.ts
```
Server: `http://localhost:3000` (runs SQLite migrations on boot).

### 3) Web
```bash
cd src/web
npm ci
VITE_API_BASE_URL=http://localhost:3000 VITE_WS_URL=ws://localhost:3000/ws npm run dev
```
Open the Vite URL, sign up two users in two browsers, start a DM, hit **Live**.

### 4) Android
```bash
cd src/android
# set API_BASE_URL / WS_BASE_URL via gradle properties or defaults (10.0.2.2 for emulator)
JAVA_HOME=/usr/lib/jvm/java-17-openjdk ANDROID_HOME=/path/to/android-sdk ./gradlew :app:assembleDebug
```
APK: `src/android/app/build/outputs/apk/debug/app-debug.apk`

## TURN / real calls
Real cross-network video needs Coturn + reachable host config. See:
- [`docs/START.md`](docs/START.md) — local/dev startup
- [`docs/RUNBOOK.md`](docs/RUNBOOK.md) — env, TURN, verification notes, known gaps
- [`infra/`](infra/) — Postgres + Coturn compose

## Repo layout

```text
src/shared/   # typed API + WS/live contracts (source of truth)
src/server/   # Node/TS server (HTTP + WS + DB + media + TURN creds)
src/web/      # Vite/React web client
src/android/  # Native Android (Kotlin + Compose)
infra/        # docker-compose (Postgres + Coturn), coturn config
docs/         # runbook + start guide
```

## Tests / checks

```bash
# server typecheck + tests
cd src/server && npx tsc -p tsconfig.json --noEmit
cd src/server && node --experimental-strip-types --test \
  src/auth/__tests__/auth.smoke.test.ts src/conversations/__tests__/service.test.ts \
  src/messages/__tests__/messages.test.ts src/users/__tests__/users.test.ts \
  src/reactions/reactions.test.ts src/turn/__tests__/credentials.test.ts \
  src/turn/__tests__/http.rtc.test.ts src/ws/__tests__/gateway.test.ts \
  src/storage/__tests__/storage.test.ts src/http/__tests__/media.test.ts \
  src/db/__tests__/db.test.ts

# web
cd src/web && npm run build
```

## Safety / invariants
- Video-only live mode: web uses `getUserMedia({video:true,audio:false})`; Android manifest declares no `RECORD_AUDIO`.
- Drafts are ephemeral: relayed over WS/DC during active live session only; never stored/logged.

## Docs
- [Start guide](docs/START.md)
- [Runbook](docs/RUNBOOK.md)
